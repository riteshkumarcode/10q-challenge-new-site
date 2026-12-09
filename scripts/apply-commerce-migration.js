// LEGACY TOOL (guarded, 2026-12-04): re-executes commerce migrations 03 and 04 directly, bypassing the registry.
const { guardLegacyDbTool } = require('./lib/legacy-db-tool-guard');
const { target: guardedTarget } = guardLegacyDbTool({
  tool: 'apply-commerce-migration',
  purpose: 're-execute migrations/commerce/03 and 04 on one PGlite directory and list its invoices',
});
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

async function applyMigration() {
  const dataDir = guardedTarget; // explicit LEGACY_DB_TOOL_TARGET (no default)
  const db = new PGlite(dataDir);

  const sql03Path = path.join(__dirname, '..', 'migrations', 'commerce', '03_orders_coupons_settlement_schema.sql');
  const sql04Path = path.join(__dirname, '..', 'migrations', 'commerce', '04_invoices_schema.sql');

  if (fs.existsSync(sql03Path)) {
    console.log('Ensuring 03_orders_coupons_settlement_schema.sql is applied...');
    await db.exec(fs.readFileSync(sql03Path, 'utf8'));
  }

  if (fs.existsSync(sql04Path)) {
    console.log('Applying 04_invoices_schema.sql...');
    await db.exec(fs.readFileSync(sql04Path, 'utf8'));
    console.log('✓ Migration 04 applied successfully!');
  }

  const tables = await db.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'commerce'
    ORDER BY table_name;
  `);
  console.log('Commerce tables now available:');
  console.table(tables.rows);

  const invoices = await db.query(`SELECT invoice_number, order_id, final_amount, status, issued_at FROM commerce.invoices;`);
  console.log(`Invoices count: ${invoices.rows.length}`);
  console.table(invoices.rows);

  await db.close();
}

applyMigration().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
