// LEGACY TOOL (guarded, 2026-12-04): DELETES its target directory, then rebuilds it from migrations
// 01-04 + learning 01-02 only (no 05+) and seeds one test enrolment. Registered disposable sandbox children only (lib/legacy-db-tool-guard.js).
const { guardLegacyDbTool } = require('./lib/legacy-db-tool-guard');
const { target: guardedTarget } = guardLegacyDbTool({
  tool: 'reinit-commerce-db',
  purpose: 'delete a PGlite directory and rebuild an early commerce schema with one seeded enrolment',
  destructive: true,
});
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

async function main() {
  const root = path.resolve(__dirname, '..');
  const dbDir = guardedTarget; // explicit LEGACY_DB_TOOL_TARGET, a registered sandbox child (no default)

  console.log('[reinit-commerce-db] Cleaning directory:', dbDir);
  if (fs.existsSync(dbDir)) {
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
  fs.mkdirSync(dbDir, { recursive: true });

  console.log('[reinit-commerce-db] Initializing fresh PGlite instance...');
  const db = new PGlite(dbDir);
  await db.waitReady;

  const m1 = fs.readFileSync(path.join(root, 'migrations', 'commerce', '01_init_commerce_schema.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 01_init_commerce_schema.sql...');
  await db.exec(m1);

  const m2 = fs.readFileSync(path.join(root, 'migrations', 'commerce', '02_settlement_procedure.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 02_settlement_procedure.sql...');
  await db.exec(m2);

  const m3 = fs.readFileSync(path.join(root, 'migrations', 'commerce', '03_orders_coupons_settlement_schema.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 03_orders_coupons_settlement_schema.sql...');
  await db.exec(m3);

  const m4 = fs.readFileSync(path.join(root, 'migrations', 'commerce', '04_invoices_schema.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 04_invoices_schema.sql...');
  await db.exec(m4);

  const l1 = fs.readFileSync(path.join(root, 'migrations', 'learning', '01_init_learning_schema.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 01_init_learning_schema.sql...');
  await db.exec(l1);

  const l2 = fs.readFileSync(path.join(root, 'migrations', 'learning', '02_doubts_and_notes_schema.sql'), 'utf8');
  console.log('[reinit-commerce-db] Applying 02_doubts_and_notes_schema.sql...');
  await db.exec(l2);

  // Seed default test enrollment to preserve classroom access verification
  await db.query(`
    INSERT INTO commerce.enrollments (
      user_id, course_id, settlement_status, enrollment_source, access_state
    ) VALUES (
      8, '1', 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'PROVISIONED'
    ) ON CONFLICT DO NOTHING;
  `);

  console.log('[reinit-commerce-db] Commerce database pristine and fully initialized!');
  await db.close();
}

main().catch((err) => {
  console.error('[reinit-commerce-db fatal]', err);
  process.exit(1);
});
