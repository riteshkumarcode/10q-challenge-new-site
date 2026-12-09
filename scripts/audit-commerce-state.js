const path = require('path');
const fs = require('fs');

async function runAudit() {
  console.log('=== COMMERCE ARCHITECTURE AUDIT ===');
  const { PGlite } = require('@electric-sql/pglite');
  const dataDir = path.join(__dirname, '..', 'database', 'pg_commerce_dev');
  console.log('PGlite dataDir:', dataDir, 'exists:', fs.existsSync(dataDir));

  const db = new PGlite(dataDir);
  const tablesRes = await db.query(`
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name;
  `);
  console.log('Tables found:');
  console.table(tablesRes.rows);

  // Check columns for existing commerce tables if any
  for (const t of tablesRes.rows) {
    if (t.table_schema === 'commerce') {
      const cols = await db.query(`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'commerce' AND table_name = $1
        ORDER BY ordinal_position;
      `, [t.table_name]);
      console.log(`\nColumns for commerce.${t.table_name}:`);
      console.table(cols.rows);

      const countRes = await db.query(`SELECT COUNT(*) as cnt FROM commerce."${t.table_name}";`);
      console.log(`Row count for commerce.${t.table_name}:`, countRes.rows[0].cnt);
    }
  }

  // Check courses pricing source
  const coursesFile = path.join(__dirname, '..', 'data', 'courses.json');
  if (fs.existsSync(coursesFile)) {
    const courses = JSON.parse(fs.readFileSync(coursesFile, 'utf8'));
    console.log(`\nCourses in data/courses.json (${courses.length} courses):`);
    for (const c of courses.slice(0, 5)) {
      console.log(`ID: ${c.id}, Slug: ${c.slug}, Title: ${c.title}, Price: ${c.price}, OriginalPrice: ${c.originalPrice}, Discount: ${c.discount}`);
    }
  }

  // Check coupons file if any
  const couponsFile = path.join(__dirname, '..', 'data', 'coupons.json');
  console.log('data/coupons.json exists:', fs.existsSync(couponsFile));
  if (fs.existsSync(couponsFile)) {
    const coupons = JSON.parse(fs.readFileSync(couponsFile, 'utf8'));
    console.log(`Coupons in data/coupons.json:`, coupons);
  }

  // Check orders file if any
  const ordersFile = path.join(__dirname, '..', 'data', 'orders.json');
  console.log('data/orders.json exists:', fs.existsSync(ordersFile));
  if (fs.existsSync(ordersFile)) {
    const orders = JSON.parse(fs.readFileSync(ordersFile, 'utf8'));
    console.log(`Orders in data/orders.json (${orders.length} orders)`);
  }

  await db.close();
}

runAudit().catch(err => {
  console.error('Audit failed:', err);
  process.exit(1);
});
