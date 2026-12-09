#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: STANDALONE CRON PUBLISHER CLI
 * ==============================================================================
 * Designed for direct Node.js execution via Hostinger crontab or local automation.
 * Usage:
 *   node scripts/cron-publish.js [--batch=10] [--worker=worker-1] [--revalidate] [--verbose]
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Ensure root is in module search path
const projectRoot = path.resolve(__dirname, '..');
process.chdir(projectRoot);

async function run() {
  console.log(`[cron-publish] Starting scheduled publication runner at ${new Date().toISOString()}`);

  const args = process.argv.slice(2);
  const getArg = (prefix) => {
    const item = args.find((a) => a.startsWith(prefix));
    return item ? item.split('=')[1] : null;
  };

  const batchSize = parseInt(getArg('--batch') || '10', 10);
  const workerId = getArg('--worker') || `cron-cli-${crypto.randomUUID()}`;
  const doRevalidate = args.includes('--revalidate');
  const verbose = args.includes('--verbose');

  let SchedulerService, RevalidationService, closeContentDb;
  try {
    // Dynamic import of TypeScript compiled or TS-Node / TS-compatible content services
    // Since Next.js uses TS, we can use ts-node or register esbuild/sucrase or load directly if compiled
    // Or we provide a clean JavaScript driver that imports the database and executes the exact SQL queries
    const contentDb = require('./lib/content-db-helper');
    const { executeSchedulerCycle, processOutbox } = contentDb;

    const cycleResult = await executeSchedulerCycle(workerId, batchSize);
    console.log(`[cron-publish] Cycle completed:`);
    console.log(`  - Worker ID: ${cycleResult.workerId}`);
    console.log(`  - Claimed: ${cycleResult.claimedCount}`);
    console.log(`  - Published: ${cycleResult.publishedCount}`);
    console.log(`  - Failed: ${cycleResult.failedCount}`);
    console.log(`  - Expired Leases Recovered: ${cycleResult.expiredLeasesRecovered}`);

    if (cycleResult.errors.length > 0) {
      console.warn(`[cron-publish] Warnings / Errors encountered:`);
      cycleResult.errors.forEach((e) => console.warn(`    * ${e}`));
    }

    if (doRevalidate) {
      console.log(`[cron-publish] Processing revalidation outbox...`);
      const revalResult = await processOutbox(workerId, batchSize);
      console.log(`  - Revalidations processed: ${revalResult.processed}`);
      console.log(`  - Delivered: ${revalResult.delivered}`);
      console.log(`  - Failed: ${revalResult.failed}`);
    }

    await contentDb.close();
    console.log(`[cron-publish] Execution finished successfully.`);
    process.exit(0);
  } catch (err) {
    console.error(`[cron-publish] FATAL: Scheduled publishing run failed:`, err.message);
    if (verbose) console.error(err.stack);
    process.exit(1);
  }
}

run();
