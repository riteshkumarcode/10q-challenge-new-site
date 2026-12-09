// ==============================================================================
// 10Q CHALLENGE — shared, non-privileged account seeding for acceptance / staging databases
// (Phase 3.1B, owner-approved).
//
// Rules enforced here for every seeding script:
//   * No default Super Admin and no implicit admin privilege: an ADMIN account is always created
//     with adminRole = NULL (no permission at all) — the seed specification may not carry a role.
//   * Missing role means no access (the application fails closed on a NULL adminRole).
//   * Re-seeding an existing account updates only its display name, password and contact fields;
//     it never changes role, adminRole or isActive (existing role values are preserved).
//   * The first Super Admin is assigned only through the guarded, audited workflow:
//       node scripts/assign-admin-role.js --db <db> --user-id <id> --email <email> --role SUPER_ADMIN --operator "<name>"
// ==============================================================================
'use strict';

const BASE_ROLES = ['ADMIN', 'STUDENT', 'FACULTY'];
const FORBIDDEN_FIELDS = ['adminRole', 'permissions', 'privileges', 'isSuperAdmin', 'superAdmin'];

const FIRST_SUPER_ADMIN_NOTICE =
  'Seeded administrators have NO role and NO admin permission. Assign the first Super Admin explicitly with: ' +
  'node scripts/assign-admin-role.js --db <db> --user-id <id> --email <email> --role SUPER_ADMIN --operator "<name>" (dry run first, then --confirm).';

/** Creates the application's users table when absent; adds the adminRole column; refuses foreign schemas. */
function ensureAuthUsersSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fullName TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      mobileNumber TEXT,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'STUDENT',
      targetExam TEXT,
      isActive INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      adminRole TEXT
    );
  `);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  for (const c of ['fullName', 'email', 'passwordHash', 'role', 'isActive', 'createdAt', 'updatedAt']) {
    if (!cols.includes(c)) {
      throw new Error(`[SEED GUARD] users table does not have the application schema (missing column "${c}"). ` +
        'Refusing to seed: use a fresh database file or migrate it deliberately.');
    }
  }
  if (!cols.includes('adminRole')) db.exec('ALTER TABLE users ADD COLUMN adminRole TEXT');
}

/**
 * Seeds accounts without privileges.
 *   accounts: [{ fullName, email, passwordHash, role: 'ADMIN'|'STUDENT'|'FACULTY', mobileNumber?, targetExam? }]
 * Returns { created: [{id,email,role}], updated: [{id,email,role}], adminsWithoutRole: [email] }.
 */
function seedAuthAccounts(db, accounts, { now = new Date().toISOString() } = {}) {
  ensureAuthUsersSchema(db);
  for (const a of accounts) {
    const bad = FORBIDDEN_FIELDS.filter((f) => a[f] !== undefined && a[f] !== null);
    if (bad.length) throw new Error(`[SEED GUARD] seed account ${a.email} specifies ${bad.join(', ')}; seed accounts are never privileged.`);
    if (!BASE_ROLES.includes(a.role)) throw new Error(`[SEED GUARD] seed account ${a.email} has unknown role ${a.role}.`);
    if (!a.email || !a.passwordHash || !a.fullName) throw new Error('[SEED GUARD] fullName, email and passwordHash are required.');
  }
  const created = [];
  const updated = [];
  const find = db.prepare('SELECT id, role, adminRole, isActive FROM users WHERE email = ? COLLATE NOCASE');
  const insert = db.prepare(`INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, adminRole, targetExam, isActive, createdAt, updatedAt)
                             VALUES (?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`);
  const update = db.prepare('UPDATE users SET fullName = ?, mobileNumber = ?, passwordHash = ?, targetExam = ?, updatedAt = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const a of accounts) {
      const email = a.email.trim().toLowerCase();
      const existing = find.get(email);
      if (existing) {
        if (existing.role !== a.role) throw new Error(`[SEED GUARD] ${email} already exists with role ${existing.role}; seeding never changes roles.`);
        update.run(a.fullName, a.mobileNumber || null, a.passwordHash, a.targetExam || null, now, existing.id);
        updated.push({ id: Number(existing.id), email, role: existing.role });
      } else {
        const r = insert.run(a.fullName, email, a.mobileNumber || null, a.passwordHash, a.role, a.targetExam || null, now, now);
        created.push({ id: Number(r.lastInsertRowid), email, role: a.role });
      }
    }
    // Post-condition: nothing created by this run holds an admin role.
    for (const c of created) {
      const row = find.get(c.email);
      if (row.adminRole !== null) throw new Error(`[SEED GUARD] ${c.email} unexpectedly holds adminRole ${row.adminRole}.`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  const adminsWithoutRole = db.prepare("SELECT email FROM users WHERE role = 'ADMIN' AND adminRole IS NULL ORDER BY id").all().map((r) => r.email);
  return { created, updated, adminsWithoutRole };
}

module.exports = { seedAuthAccounts, ensureAuthUsersSchema, FIRST_SUPER_ADMIN_NOTICE };
