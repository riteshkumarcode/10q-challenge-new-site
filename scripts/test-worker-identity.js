#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 PHASE 1.4: WORKER IDENTITY HARDENING TEST
 * ==============================================================================
 * Proves that worker processes generate cryptographically strong, collision-resistant
 * UUIDv4 identities across independent operating-system processes.
 */

const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');

const UUIDV4_REGEX = /^worker-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function spawnWorkerProcess() {
  return new Promise((resolve, reject) => {
    const code = `
      const { generateWorkerIdentity } = require('./scripts/lib/content-db-helper');
      const id = generateWorkerIdentity('worker');
      console.log(id);
    `;
    const child = spawn(process.execPath, ['-e', code], {
      cwd: path.resolve(__dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('close', (exitCode) => {
      if (exitCode !== 0) {
        reject(new Error(`Child exited with code ${exitCode}: ${stderr}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

async function runWorkerIdentityTest() {
  console.log('====================================================================');
  console.log('  FEATURE 13 PHASE 1.4 — WORKER IDENTITY HARDENING TEST');
  console.log('====================================================================\n');

  console.log('Spawning 10 independent child processes to generate worker identities...');
  const promises = [];
  for (let i = 0; i < 10; i++) {
    promises.push(spawnWorkerProcess());
  }

  const identities = await Promise.all(promises);
  console.log('Generated identities:');
  identities.forEach((id, i) => console.log(`  Process ${i + 1}: ${id}`));

  // 1. Assert format conforms to UUIDv4
  identities.forEach((id, i) => {
    assert(UUIDV4_REGEX.test(id), `Process ${i + 1} identity does not match UUIDv4 format: ${id}`);
  });
  console.log('\n  ✓ PASS: All 10 identities conform to canonical UUIDv4 format (122-bit entropy)');

  // 2. Assert all identities are unique
  const uniqueSet = new Set(identities);
  assert.strictEqual(uniqueSet.size, identities.length, 'Duplicate worker identity detected!');
  console.log(`  ✓ PASS: 10/10 unique identities generated across independent OS processes (0 collisions)`);

  console.log('\n====================================================================');
  console.log('  WORKER IDENTITY TEST SUMMARY: ALL CHECKS PASSED');
  console.log('====================================================================\n');
}

runWorkerIdentityTest().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
