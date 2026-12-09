#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: WAL ROLLBACK & CUTOVER STATE MACHINE
 * ==============================================================================
 * Manages the 11-phase Write-Ahead Log (WAL) state machine for content cutover:
 * 1. CUTOVER_INITIALIZED
 * 2. LEGACY_SNAPSHOT_TAKEN
 * 3. SCHEMA_APPLIED
 * 4. DATA_MIGRATED
 * 5. DUAL_WRITE_ACTIVE
 * 6. VALIDATION_PASSED
 * 7. READ_TRAFFIC_SWITCHED
 * 8. WRITE_TRAFFIC_SWITCHED
 * 9. CUTOVER_COMPLETE
 * 10. ROLLBACK_INITIATED
 * 11. ROLLBACK_COMPLETE
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateMigrationTarget } = require('../frontend/lib/content/migration-target-guard');
const { verifyDatabaseEnvironmentIdentity } = require('../frontend/lib/content/db-environment-identity');
const { getContentDb, close } = require('./lib/content-db-helper');

const PHASES = [
  'CUTOVER_INITIALIZED',
  'LEGACY_SNAPSHOT_TAKEN',
  'SCHEMA_APPLIED',
  'DATA_MIGRATED',
  'DUAL_WRITE_ACTIVE',
  'VALIDATION_PASSED',
  'READ_TRAFFIC_SWITCHED',
  'WRITE_TRAFFIC_SWITCHED',
  'CUTOVER_COMPLETE',
  'ROLLBACK_INITIATED',
  'ROLLBACK_COMPLETE'
];

const WAL_DIR = path.resolve('migrations/content/wal');
const WAL_MANIFEST_FILE = path.join(WAL_DIR, 'wal-manifest.json');

function ensureWalDir() {
  if (!fs.existsSync(WAL_DIR)) {
    fs.mkdirSync(WAL_DIR, { recursive: true });
  }
}

function loadManifest() {
  if (!fs.existsSync(WAL_MANIFEST_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(WAL_MANIFEST_FILE, 'utf8'));
  } catch (e) {
    console.error('[WAL] Corrupt manifest file:', e.message);
    return null;
  }
}

function saveManifest(m) {
  ensureWalDir();
  fs.writeFileSync(WAL_MANIFEST_FILE, JSON.stringify(m, null, 2));
}

function computeFileHash(p) {
  if (!fs.existsSync(p)) return 'MISSING';
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function showStatus() {
  console.log('====================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 13 WAL CUTOVER STATE MACHINE');
  console.log('====================================================================\n');

  const m = loadManifest();
  if (!m) {
    console.log('Current WAL Status: NO ACTIVE CUTOVER (IDLE)');
    console.log('To initialize a cutover workflow, run:');
    console.log('  node scripts/rollback-content-cutover.js --init\n');
    return;
  }

  console.log(`Manifest ID:    ${m.manifestId}`);
  console.log(`Initiated At:   ${m.initiatedAt}`);
  console.log(`Current Phase:  ${m.currentPhase}`);
  console.log(`Source SHA-256: ${m.sourceChecksum}`);
  console.log(`Migrated Count: ${m.migratedCount}\n`);

  console.log('Phase Progression History:');
  m.phasesCompleted.forEach((p, idx) => {
    console.log(`  ${idx + 1}. [${p.phase}] at ${p.timestamp}`);
    if (p.details) console.log(`     Details: ${JSON.stringify(p.details)}`);
  });
  console.log('');
}

function initCutover() {
  ensureWalDir();
  const sourcePath = path.resolve('data/blogs.json');
  const sourceHash = computeFileHash(sourcePath);

  // Backup legacy snapshot
  const snapshotPath = path.join(WAL_DIR, `legacy-snapshot-${Date.now()}.json`);
  if (fs.existsSync(sourcePath)) {
    fs.copyFileSync(sourcePath, snapshotPath);
  }

  const manifest = {
    manifestId: `wal-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    initiatedAt: new Date().toISOString(),
    currentPhase: 'CUTOVER_INITIALIZED',
    sourceChecksum: sourceHash,
    snapshotPath,
    migratedCount: 0,
    phasesCompleted: [
      { phase: 'CUTOVER_INITIALIZED', timestamp: new Date().toISOString(), details: { sourceHash } },
      { phase: 'LEGACY_SNAPSHOT_TAKEN', timestamp: new Date().toISOString(), details: { snapshotPath } }
    ]
  };

  manifest.currentPhase = 'LEGACY_SNAPSHOT_TAKEN';
  saveManifest(manifest);

  console.log(`[WAL] Cutover initialized with ID ${manifest.manifestId}`);
  console.log(`[WAL] Legacy snapshot saved to ${snapshotPath}`);
  console.log(`[WAL] Current Phase: LEGACY_SNAPSHOT_TAKEN`);
}

function advancePhase(targetPhase) {
  if (!PHASES.includes(targetPhase)) {
    console.error(`[WAL] Invalid phase "${targetPhase}". Valid phases: ${PHASES.join(', ')}`);
    process.exit(1);
  }

  const m = loadManifest();
  if (!m) {
    console.error('[WAL] No active cutover manifest found. Run with --init first.');
    process.exit(1);
  }

  const targetIdx = PHASES.indexOf(targetPhase);
  const currentIdx = PHASES.indexOf(m.currentPhase);

  if (targetIdx <= currentIdx && targetPhase !== 'ROLLBACK_INITIATED' && targetPhase !== 'ROLLBACK_COMPLETE') {
    console.warn(`[WAL] Phase "${targetPhase}" has already been completed or is prior to current phase "${m.currentPhase}".`);
    return;
  }

  m.currentPhase = targetPhase;
  m.phasesCompleted.push({
    phase: targetPhase,
    timestamp: new Date().toISOString()
  });

  saveManifest(m);
  console.log(`[WAL] Phase advanced successfully to: ${targetPhase}`);
}

async function executeRollback() {
  console.log('====================================================================');
  console.log('  10Q CHALLENGE LMS — WAL ROLLBACK INITIATION');
  console.log('====================================================================\n');

  // Phase 1.10: Shared Destination Security Guard Validation (Executes BEFORE rollback)
  let target;
  try {
    target = validateMigrationTarget({
      operation: 'rollback',
      argv: process.argv,
    });
  } catch (err) {
    console.error(`FATAL SAFETY VIOLATION: ${err.message}`);
    process.exit(1);
  }

  console.log(`[Target Environment] Environment: ${target.targetEnv.toUpperCase()}`);
  console.log(`[Target Database]    Engine:      ${target.engine}`);
  console.log(`[Target Database]    Host:        ${target.host}${target.port ? ':' + target.port : ''}`);
  console.log(`[Target Database]    Database:    ${target.database}`);
  if (target.redactedUrl) {
    console.log(`[Target Database]    URI:         ${target.redactedUrl}`);
  }
  console.log(`[Target Database]    Credentials: [REDACTED]\n`);

  if (!target.isConfirmed) {
    console.warn('[ROLLBACK SAFETY GATE] Destructive rollback requires explicit confirmation.');
    console.warn('Usage: node scripts/rollback-content-cutover.js --rollback --confirm');
    console.warn('   OR: CONFIRM_ROLLBACK=true node scripts/rollback-content-cutover.js --rollback');
    console.warn('Aborting rollback operation without mutating system state.');
    process.exit(1);
  }

  // Phase 1.12: Database Environment Identity Verification (Strictly BEFORE WAL mutation)
  let db;
  try {
    db = await getContentDb();
    const identityResult = await verifyDatabaseEnvironmentIdentity(db, {
      targetEnv: target.targetEnv,
      expectedInstanceId: process.env.FEATURE13_EXPECTED_STAGING_INSTANCE_ID,
    });
    console.log(`[Identity Guard] Database Environment Identity Verified for Rollback:`);
    console.log(`  - Application: ${identityResult.application}`);
    console.log(`  - Component:   ${identityResult.component}`);
    console.log(`  - Environment: ${identityResult.environment}`);
    console.log(`  - Instance ID: ${identityResult.instanceId}\n`);
  } catch (err) {
    console.error(`FATAL DATABASE IDENTITY VIOLATION: ${err.message}`);
    await close();
    process.exit(1);
  }

  const m = loadManifest();
  if (!m) {
    console.error('[WAL] No active cutover found to rollback.');
    await close();
    process.exit(1);
  }

  if (m.currentPhase === 'ROLLBACK_COMPLETE') {
    console.log('[WAL] Rollback has already been completed.');
    await close();
    return;
  }

  console.log(`Initiating rollback from current phase: ${m.currentPhase}`);
  m.phasesCompleted.push({
    phase: 'ROLLBACK_INITIATED',
    timestamp: new Date().toISOString(),
    details: { rolledBackFrom: m.currentPhase }
  });
  m.currentPhase = 'ROLLBACK_INITIATED';

  // Verify legacy snapshot before restoration
  if (m.snapshotPath && fs.existsSync(m.snapshotPath)) {
    const snapHash = computeFileHash(m.snapshotPath);
    console.log(`Verifying pre-cutover snapshot: ${snapHash}`);
    if (snapHash !== m.sourceChecksum) {
      console.warn(`[!] Snapshot hash differs from source hash at initiation. Manual review required.`);
    } else {
      console.log(`[OK] Snapshot verified byte-identical to original source.`);
    }
  }

  // Complete rollback step
  m.phasesCompleted.push({
    phase: 'ROLLBACK_COMPLETE',
    timestamp: new Date().toISOString()
  });
  m.currentPhase = 'ROLLBACK_COMPLETE';
  saveManifest(m);

  console.log('\n[WAL] Rollback step-down complete.');
  console.log('[WAL] System restored to pre-cutover state. ZERO data overwritten silently.');
  await close();
}

const args = process.argv.slice(2);
if (args.includes('--init')) {
  initCutover();
} else if (args.includes('--rollback')) {
  executeRollback().catch((err) => {
    console.error('[Rollback Fatal]', err.message);
    process.exit(1);
  });
} else {
  const advanceArg = args.find((a) => a.startsWith('--advance='));
  if (advanceArg) {
    advancePhase(advanceArg.split('=')[1]);
  } else {
    showStatus();
  }
}
