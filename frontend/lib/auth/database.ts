import { uuidv7, isUuidV7 } from '../identity/uuidv7';
import path from 'path';
import fs from 'fs';
import { createRequire } from 'module';
import { assertSafeDatabaseTarget } from '../db-guard';
import { isAdminRole } from './permissions';
import { assertLoginDbNotQuarantined } from '../db-quarantine';

export interface UserEntity {
  id: number;
  fullName: string;
  email: string;
  mobileNumber?: string | null;
  passwordHash: string;
  role: 'ADMIN' | 'STUDENT' | 'FACULTY';
  /** Administrator permission role (lib/auth/permissions.ts); null for non-admins. */
  adminRole?: string | null;
  targetExam?: string | null;
  isActive: boolean;
  /**
   * Phase 3.1D credential status. null = normal. 'RESET_REQUIRED' / 'COMPROMISED' block password
   * login and invalidate every session until the password is reset (lib/auth/credential-status.ts).
   */
  credentialStatus?: string | null;
  passwordChangedAt?: string | null;
  /** Permanent public identity (UUIDv7); NULL until assigned (new accounts after the auth migration). */
  publicId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionEntity {
  id: number;
  sessionId: string;
  userId: number;
  csrfToken: string;
  expiresAt: string;
  isRevoked: boolean;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: string;
}

export interface AdminActivityLogEntity {
  id?: number;
  userId: number;
  action: string;
  module: string;
  entityId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  details?: string | null;
  timestamp?: string;
}

export interface RateLimitEntity {
  key: string;
  points: number;
  expiresAt: number;
}

// Global reference for database singleton
let sqliteDbInstance: any = null;
let hasLoggedStartup = false;

function getSqliteDb() {
  if (sqliteDbInstance) return sqliteDbInstance;

  let DatabaseSync: any;
  if (typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function') {
    try {
      DatabaseSync = (process as any).getBuiltinModule('node:sqlite')?.DatabaseSync;
    } catch (e) {}
  }
  if (!DatabaseSync) {
    try {
      DatabaseSync = eval('require')('node:sqlite').DatabaseSync;
    } catch (e) {
      const nodeRequire = createRequire(import.meta.url);
      DatabaseSync = nodeRequire('node:sqlite').DatabaseSync;
    }
  }
  
  // Establish database directory in project root / database / 10q_auth_dev.db or isolated test target
  const isIsolatedMode = process.env.TEST_DATABASE_MODE === 'isolated';
  let dbPath: string;

  if (isIsolatedMode) {
    const testSqlitePath = process.env.TEST_SQLITE_PATH;
    if (!testSqlitePath) {
      throw new Error('[FAIL-CLOSED DB GUARD] TEST_DATABASE_MODE=isolated requires TEST_SQLITE_PATH to be specified.');
    }
    assertSafeDatabaseTarget(testSqlitePath, 'sqlite');
    dbPath = path.resolve(testSqlitePath);
    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true, mode: 0o750 });
    }
  } else {
    const isProduction = process.env.NODE_ENV === 'production';
    const dataStoreDir = process.env.DATA_STORE_DIR?.trim();

    // In production, DATA_STORE_DIR is strictly mandatory to prevent ephemeral database resets
    if (isProduction && !dataStoreDir) {
      throw new Error(
        '[FAIL-CLOSED PERSISTENT STORAGE GUARD] DATA_STORE_DIR environment variable is mandatory in production. ' +
        'It must point to a persistent directory outside the application deployment workspace ' +
        'to prevent database recreation and data loss across deployments. (e.g., DATA_STORE_DIR=/home/uXXXXXXX/persistent_data)'
      );
    }

    const baseDir = dataStoreDir ? path.resolve(dataStoreDir) : process.cwd();
    const dbDir = path.join(baseDir, 'database');

    // Phase 3.1B: never fall back to a quarantined login database (checked before anything is
    // created or opened; see lib/db-quarantine.ts).
    assertLoginDbNotQuarantined(path.join(dbDir, '10q_auth_dev.db'));

    // Create database directory recursively when necessary
    if (!fs.existsSync(dbDir)) {
      try {
        fs.mkdirSync(dbDir, { recursive: true, mode: 0o750 });
      } catch (mkdirErr: any) {
        throw new Error(`[FAIL-CLOSED PERSISTENT STORAGE GUARD] Failed to create database directory '${dbDir}': ${mkdirErr.message}`);
      }
    }

    // Verify directory permissions and write access
    try {
      fs.accessSync(dbDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch (accessErr: any) {
      throw new Error(`[FAIL-CLOSED PERSISTENT STORAGE GUARD] Database directory '${dbDir}' is not readable/writable: ${accessErr.message}`);
    }

    dbPath = path.join(dbDir, '10q_auth_dev.db');

    // Verify existing database file permissions, or test write capability in directory if creating new
    if (fs.existsSync(dbPath)) {
      try {
        fs.accessSync(dbPath, fs.constants.R_OK | fs.constants.W_OK);
      } catch (fileErr: any) {
        throw new Error(`[FAIL-CLOSED PERSISTENT STORAGE GUARD] Database file '${dbPath}' exists but is not readable/writable: ${fileErr.message}`);
      }
    } else {
      try {
        const probeFile = path.join(dbDir, `.probe_write_${Date.now()}_${process.pid}`);
        fs.writeFileSync(probeFile, 'ok', { flag: 'wx' });
        fs.unlinkSync(probeFile);
      } catch (probeErr: any) {
        throw new Error(`[FAIL-CLOSED PERSISTENT STORAGE GUARD] Cannot create files in database directory '${dbDir}': ${probeErr.message}`);
      }
    }

    // Safe startup validation reporting resolved path without exposing credentials or secrets
    if (!hasLoggedStartup) {
      const persistenceType = dataStoreDir ? 'External Persistent Directory' : 'Local Workspace (Development Mode)';
      console.log(`[AUTH-DB-INITIALIZED] SQLite database active at: ${dbPath} (${persistenceType})`);
      hasLoggedStartup = true;
    }
  }

  const db = new DatabaseSync(dbPath);

  // Enable WAL and foreign keys for concurrency and integrity
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  // Initialize relational tables matching Prisma schema specifications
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
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId TEXT UNIQUE NOT NULL,
      userId INTEGER NOT NULL,
      csrfToken TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      isRevoked INTEGER NOT NULL DEFAULT 0,
      ipAddress TEXT,
      userAgent TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS admin_activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      entityId TEXT,
      ipAddress TEXT,
      userAgent TEXT,
      details TEXT,
      timestamp TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      points INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
    CREATE INDEX IF NOT EXISTS idx_sessions_sid ON user_sessions(sessionId);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(userId);
    CREATE INDEX IF NOT EXISTS idx_logs_user ON admin_activity_logs(userId);
  `);

  // ---- Phase 2 additive migration: admin sub-roles + append-only audit trail ----------
  // users.adminRole holds the administrator's permission role (see lib/auth/permissions.ts);
  // users.role stays 'ADMIN' for every administrator so existing admin gates are unchanged.
  const userColumns = (db.prepare('PRAGMA table_info(users)').all() as any[]).map((c) => c.name);
  if (!userColumns.includes('adminRole')) {
    db.exec('ALTER TABLE users ADD COLUMN adminRole TEXT');
  }
  // Phase 3.1A safety: existing adminRole values are NEVER rewritten when the database opens.
  // An administrator whose adminRole is NULL (pre-dates roles, or created without one) keeps
  // NULL and therefore holds no admin permissions (hasPermission fails closed) until the owner
  // assigns a role explicitly through an authorised, audited action: PUT /api/admin/roles, or
  // scripts/assign-admin-role.js when no Super Admin exists. Silent elevation at startup removed.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_logs_module_time ON admin_activity_logs(module, timestamp);
    CREATE TRIGGER IF NOT EXISTS trg_admin_logs_no_update BEFORE UPDATE ON admin_activity_logs
      BEGIN SELECT RAISE(ABORT, 'admin_activity_logs is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_admin_logs_no_delete BEFORE DELETE ON admin_activity_logs
      BEGIN SELECT RAISE(ABORT, 'admin_activity_logs is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_admin_users_no_delete BEFORE DELETE ON users WHEN OLD.role = 'ADMIN'
      BEGIN SELECT RAISE(ABORT, 'Administrator accounts are deactivated, not deleted (audit history must be preserved)'); END;
  `);

  // ---- Phase 2 additive migration: student invitations (bulk import) + e-mail provider checks ----
  // Invitation tokens are never stored: only their SHA-256 hash. Tokens are single-use and expire.
  db.exec(`
    CREATE TABLE IF NOT EXISTS student_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      expiresAt TEXT NOT NULL,
      usedAt TEXT,
      revokedAt TEXT,
      createdAt TEXT NOT NULL,
      createdBy INTEGER NOT NULL,
      deliveryStatus TEXT NOT NULL DEFAULT 'PENDING',
      deliveryError TEXT,
      deliveryAttempts INTEGER NOT NULL DEFAULT 0,
      lastDeliveryAt TEXT,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_invitations_user ON student_invitations(userId);
    CREATE TABLE IF NOT EXISTS email_provider_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      configFingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      checkedBy INTEGER NOT NULL,
      checkedAt TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_email_checks_no_update BEFORE UPDATE ON email_provider_checks
      BEGIN SELECT RAISE(ABORT, 'email_provider_checks is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_email_checks_no_delete BEFORE DELETE ON email_provider_checks
      BEGIN SELECT RAISE(ABORT, 'email_provider_checks is append-only'); END;
  `);

  // ---- Phase 3.1D additive migration: credential compromise handling + password reset ----------
  // credentialStatus NULL = normal; RESET_REQUIRED / COMPROMISED block password login and every
  // session until a password reset (lib/auth/credential-status.ts). Columns are only ADDED; no
  // existing value is rewritten when the database opens. Reset tokens are never stored: only their
  // SHA-256 hash; they are single-use and expire (lib/auth/password-reset.ts).
  const userCols31d = (db.prepare('PRAGMA table_info(users)').all() as any[]).map((c) => c.name);
  for (const [col, ddl] of [
    ['credentialStatus', 'ALTER TABLE users ADD COLUMN credentialStatus TEXT'],
    ['credentialStatusReason', 'ALTER TABLE users ADD COLUMN credentialStatusReason TEXT'],
    ['credentialStatusAt', 'ALTER TABLE users ADD COLUMN credentialStatusAt TEXT'],
    ['passwordChangedAt', 'ALTER TABLE users ADD COLUMN passwordChangedAt TEXT'],
  ] as const) {
    if (!userCols31d.includes(col)) db.exec(ddl);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      expiresAt TEXT NOT NULL,
      usedAt TEXT,
      revokedAt TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_reset_tokens_user ON password_reset_tokens(userId);
    CREATE TRIGGER IF NOT EXISTS trg_reset_tokens_no_delete BEFORE DELETE ON password_reset_tokens
      BEGIN SELECT RAISE(ABORT, 'password_reset_tokens is retained as audit evidence'); END;
    CREATE TRIGGER IF NOT EXISTS trg_sessions_no_delete_31d BEFORE DELETE ON user_sessions
      WHEN OLD.isRevoked = 1 AND OLD.userId IN (SELECT id FROM users WHERE credentialStatus IS NOT NULL)
      BEGIN SELECT RAISE(ABORT, 'sessions of a compromised account are retained as evidence'); END;
  `);

  sqliteDbInstance = db;
  return db;
}

// Phase 4.4 test seam: lets the UUID suite simulate generator failure / collisions. Refused in
// production; the default is the real UUIDv7 generator.
let publicIdFactory: () => string = () => uuidv7();
export function __setPublicIdFactoryForTests(factory: (() => string) | null): void {
  if (process.env.NODE_ENV === 'production') throw new Error('test seam not available in production');
  publicIdFactory = factory ?? (() => uuidv7());
}

const columnCache = new WeakMap<object, Set<string>>();
function usersHasColumn(db: any, col: string): boolean {
  let cols = columnCache.get(db);
  if (!cols || !cols.has(col)) {
    cols = new Set((db.prepare("PRAGMA table_info('users')").all() as any[]).map((c) => String(c.name)));
    columnCache.set(db, cols);
  }
  return cols.has(col);
}

function rowToUser(row: any): UserEntity {
  return {
    id: Number(row.id),
    fullName: row.fullName,
    email: row.email,
    mobileNumber: row.mobileNumber,
    passwordHash: row.passwordHash,
    role: row.role as 'ADMIN' | 'STUDENT' | 'FACULTY',
    adminRole: row.role === 'ADMIN' ? (row.adminRole ?? null) : null,
    targetExam: row.targetExam,
    isActive: Boolean(row.isActive),
    credentialStatus: row.credentialStatus ?? null,
    passwordChangedAt: row.passwordChangedAt ?? null,
    publicId: row.publicId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const AuthDb = {
  // User operations
  findUserByEmail(email: string): UserEntity | null {
    const db = getSqliteDb();
    const stmt = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1');
    const row = stmt.get(email.trim().toLowerCase()) as any;
    if (!row) return null;
    return rowToUser(row);
  },

  findUserById(id: number): UserEntity | null {
    const db = getSqliteDb();
    const stmt = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    const row = stmt.get(id) as any;
    if (!row) return null;
    return rowToUser(row);
  },

  getDb(): any {
    return getSqliteDb();
  },

  getDatabaseInfo(): { dbPath: string; isPersistent: boolean; exists: boolean } {
    const isIsolatedMode = process.env.TEST_DATABASE_MODE === 'isolated';
    if (isIsolatedMode) {
      const p = process.env.TEST_SQLITE_PATH ? path.resolve(process.env.TEST_SQLITE_PATH) : '';
      return { dbPath: p, isPersistent: false, exists: fs.existsSync(p) };
    }
    const dataStoreDir = process.env.DATA_STORE_DIR?.trim();
    const baseDir = dataStoreDir ? path.resolve(dataStoreDir) : process.cwd();
    const resolvedPath = path.join(baseDir, 'database', '10q_auth_dev.db');
    return {
      dbPath: resolvedPath,
      isPersistent: Boolean(dataStoreDir),
      exists: fs.existsSync(resolvedPath),
    };
  },

  listUsers(options?: {
    role?: string;
    search?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  }): { users: UserEntity[]; total: number } {
    const db = getSqliteDb();
    const conditions: string[] = [];
    const params: any[] = [];

    if (options?.role && options.role !== 'ALL') {
      conditions.push('role = ?');
      params.push(options.role.toUpperCase());
    }

    if (typeof options?.isActive === 'boolean') {
      conditions.push('isActive = ?');
      params.push(options.isActive ? 1 : 0);
    }

    if (options?.search && options.search.trim()) {
      const q = `%${options.search.trim().toLowerCase()}%`;
      conditions.push('(LOWER(fullName) LIKE ? OR LOWER(email) LIKE ? OR mobileNumber LIKE ?)');
      params.push(q, q, q);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countSql = `SELECT COUNT(*) as total FROM users ${whereClause}`;
    const countStmt = db.prepare(countSql);
    const totalRow = (countStmt.get(...params) as any) || { total: 0 };
    const total = Number(totalRow.total || 0);

    const limit = options?.limit ?? 100;
    const offset = options?.offset ?? 0;
    const querySql = `SELECT * FROM users ${whereClause} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const queryStmt = db.prepare(querySql);
    const rows = queryStmt.all(...params, limit, offset) as any[];

    const users: UserEntity[] = rows.map(rowToUser);

    return { users, total };
  },

  /**
   * Phase 4.4: the publicId for an account about to be INSERTed by another module (bulk invitation
   * import), under the same rules as createUser: null only when the column does not exist outside
   * production; throws in production without the column, or when generation fails, so the caller's
   * transaction rolls back and no account is created without its identity.
   */
  newAccountPublicId(): string | null {
    const db = getSqliteDb();
    if (!usersHasColumn(db, 'publicId')) {
      if (process.env.NODE_ENV === 'production') throw new Error('users.publicId is missing: apply scripts/migrate-auth-lms.js (lms_01_account_identity); no account created');
      return null;
    }
    const id = publicIdFactory();
    if (!isUuidV7(id)) throw new Error('publicId generation failed; no account created');
    return id;
  },

  countAdmins(): number {
    const db = getSqliteDb();
    const stmt = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND isActive = 1");
    const row = stmt.get() as any;
    return Number(row?.count || 0);
  },

  createUser(user: {
    fullName: string;
    email: string;
    mobileNumber?: string | null;
    passwordHash: string;
    role: 'ADMIN' | 'STUDENT' | 'FACULTY';
    adminRole?: string | null;
    targetExam?: string | null;
    isActive?: boolean;
  }): UserEntity {
    const db = getSqliteDb();
    const now = new Date().toISOString();
    // Never default an administrator to SUPER_ADMIN. Only an explicitly supplied, valid role is
    // stored; a missing or unknown role is stored as NULL, which grants no admin permissions.
    const adminRoleValue = user.role === 'ADMIN' && isAdminRole(user.adminRole) ? user.adminRole : null;
    // Phase 4.4 (UUID, D-13 option A): the permanent public identity is written IN THE SAME INSERT
    // as the account, so an account can never exist without it: if the UUID cannot be generated or
    // stored, the INSERT fails and no row is created (the caller returns an error; the user may
    // simply retry). The same publicId is what PostgreSQL stores as student_uuid
    // (lib/identity/student-uuid.ts). Existing accounts are never backfilled here (rule 9).
    // In production the column is mandatory (tenq-prod-init applies lms_01); a missing column
    // refuses account creation instead of silently creating an account without an identity.
    const hasPublicId = usersHasColumn(db, 'publicId');
    if (!hasPublicId && process.env.NODE_ENV === 'production') {
      throw new Error('users.publicId is missing: apply scripts/migrate-auth-lms.js (lms_01_account_identity); no account created');
    }
    const insert = (publicId: string | null) => {
      const cols = 'fullName, email, mobileNumber, passwordHash, role, adminRole, targetExam, isActive, createdAt, updatedAt' + (hasPublicId ? ', publicId' : '');
      const values = [
        user.fullName.trim(),
        user.email.trim().toLowerCase(),
        user.mobileNumber || null,
        user.passwordHash,
        user.role,
        adminRoleValue,
        user.targetExam || null,
        user.isActive !== false ? 1 : 0,
        now,
        now,
        ...(hasPublicId ? [publicId] : []),
      ];
      return db.prepare(`INSERT INTO users (${cols}) VALUES (${values.map(() => '?').join(', ')})`).run(...values);
    };

    let result: any;
    let publicId: string | null = null;
    // Only a publicId collision (practically impossible with UUIDv7) is retried, with a NEW UUID;
    // every other failure (duplicate e-mail, generator failure, I/O) propagates with nothing written.
    for (let attempt = 1; ; attempt++) {
      publicId = hasPublicId ? publicIdFactory() : null;
      if (hasPublicId && !isUuidV7(publicId)) throw new Error('publicId generation failed; no account created');
      try {
        result = insert(publicId);
        break;
      } catch (e: any) {
        const collision = hasPublicId && /UNIQUE constraint failed: users\.publicId/i.test(String(e?.message));
        if (!collision || attempt >= 3) throw e;
        console.warn(`[AuthDb] publicId collision on account creation; retrying with a new UUID (attempt ${attempt + 1})`);
      }
    }

    const insertedId = Number(result.lastInsertRowid);
    return {
      id: insertedId,
      fullName: user.fullName.trim(),
      email: user.email.trim().toLowerCase(),
      mobileNumber: user.mobileNumber || null,
      passwordHash: user.passwordHash,
      role: user.role,
      adminRole: adminRoleValue,
      targetExam: user.targetExam || null,
      isActive: user.isActive !== false,
      publicId,
      createdAt: now,
      updatedAt: now,
    };
  },

  updateUser(
    id: number,
    data: {
      fullName?: string;
      mobileNumber?: string | null;
      targetExam?: string | null;
    }
  ): UserEntity | null {
    const db = getSqliteDb();
    const existing = this.findUserById(id);
    if (!existing) return null;

    const updates: string[] = [];
    const params: any[] = [];

    if (data.fullName !== undefined) {
      updates.push('fullName = ?');
      params.push(data.fullName.trim());
    }

    if (data.mobileNumber !== undefined) {
      updates.push('mobileNumber = ?');
      params.push(data.mobileNumber ? data.mobileNumber.trim() : null);
    }

    if (data.targetExam !== undefined) {
      updates.push('targetExam = ?');
      params.push(data.targetExam ? data.targetExam.trim() : null);
    }

    if (updates.length === 0) {
      return existing;
    }

    const now = new Date().toISOString();
    updates.push('updatedAt = ?');
    params.push(now);

    params.push(id);
    const sql = `UPDATE users SET ${updates.join(', ')} WHERE id = ?`;
    const stmt = db.prepare(sql);
    stmt.run(...params);

    return this.findUserById(id);
  },

  /** Sets an administrator's permission role. Callers validate the role value and their authority. */
  setAdminRole(id: number, adminRole: string): UserEntity | null {
    if (!isAdminRole(adminRole)) throw new Error('setAdminRole: invalid administrator role');
    const db = getSqliteDb();
    db.prepare("UPDATE users SET adminRole = ?, updatedAt = ? WHERE id = ? AND role = 'ADMIN'").run(adminRole, new Date().toISOString(), id);
    return this.findUserById(id);
  },

  /** Activates/deactivates an account (accounts are never deleted). */
  setUserActive(id: number, isActive: boolean): UserEntity | null {
    const db = getSqliteDb();
    db.prepare('UPDATE users SET isActive = ?, updatedAt = ? WHERE id = ?').run(isActive ? 1 : 0, new Date().toISOString(), id);
    return this.findUserById(id);
  },

  /** Number of active administrators holding the given permission role. */
  countActiveAdminsWithRole(adminRole: string): number {
    const db = getSqliteDb();
    const row = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN' AND isActive = 1 AND adminRole = ?").get(adminRole) as any;
    return Number(row?.c || 0);
  },

  // Session operations
  createSession(session: {
    sessionId: string;
    userId: number;
    csrfToken: string;
    expiresAt: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }): SessionEntity {
    const db = getSqliteDb();
    const now = new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO user_sessions (sessionId, userId, csrfToken, expiresAt, isRevoked, ipAddress, userAgent, createdAt)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?)
    `);

    const result = stmt.run(
      session.sessionId,
      session.userId,
      session.csrfToken,
      session.expiresAt,
      session.ipAddress || null,
      session.userAgent || null,
      now
    );

    return {
      id: Number(result.lastInsertRowid),
      sessionId: session.sessionId,
      userId: session.userId,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
      isRevoked: false,
      ipAddress: session.ipAddress || null,
      userAgent: session.userAgent || null,
      createdAt: now,
    };
  },

  findSession(sessionId: string): SessionEntity | null {
    const db = getSqliteDb();
    const stmt = db.prepare('SELECT * FROM user_sessions WHERE sessionId = ? LIMIT 1');
    const row = stmt.get(sessionId) as any;
    if (!row) return null;
    return {
      id: Number(row.id),
      sessionId: row.sessionId,
      userId: Number(row.userId),
      csrfToken: row.csrfToken,
      expiresAt: row.expiresAt,
      isRevoked: Boolean(row.isRevoked),
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt,
    };
  },

  revokeSession(sessionId: string): boolean {
    const db = getSqliteDb();
    const stmt = db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE sessionId = ?');
    const result = stmt.run(sessionId);
    return result.changes > 0;
  },

  revokeAllUserSessions(userId: number): number {
    const db = getSqliteDb();
    const stmt = db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ?');
    const result = stmt.run(userId);
    return Number(result.changes);
  },

  // Activity Log
  logAdminActivity(log: AdminActivityLogEntity): void {
    try {
      const db = getSqliteDb();
      const now = new Date().toISOString();
      const stmt = db.prepare(`
        INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        log.userId,
        log.action,
        log.module,
        log.entityId || null,
        log.ipAddress || null,
        log.userAgent || null,
        log.details || null,
        now
      );
    } catch (e) {
      console.error('[AdminActivityLog Error]', e);
    }
  },

  // Rate Limiting
  getRateLimit(key: string): { points: number; expiresAt: number } | null {
    const db = getSqliteDb();
    const now = Date.now();
    const stmt = db.prepare('SELECT points, expiresAt FROM rate_limits WHERE key = ? LIMIT 1');
    const row = stmt.get(key) as any;
    if (!row) return null;
    if (row.expiresAt <= now) {
      db.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
      return null;
    }
    return { points: Number(row.points), expiresAt: Number(row.expiresAt) };
  },

  incrementRateLimit(key: string, windowMs: number): { points: number; expiresAt: number } {
    const db = getSqliteDb();
    const now = Date.now();
    const existing = this.getRateLimit(key);

    if (existing) {
      const newPoints = existing.points + 1;
      db.prepare('UPDATE rate_limits SET points = ? WHERE key = ?').run(newPoints, key);
      return { points: newPoints, expiresAt: existing.expiresAt };
    } else {
      const expiresAt = now + windowMs;
      db.prepare('INSERT OR REPLACE INTO rate_limits (key, points, expiresAt) VALUES (?, 1, ?)').run(key, expiresAt);
      return { points: 1, expiresAt };
    }
  },

  /** Atomically count one hit (R6). Expired windows restart at 1. Single SQL statement. */
  consumeRateLimit(key: string, windowMs: number): { points: number; expiresAt: number } {
    const db = getSqliteDb();
    const now = Date.now();
    const row = db.prepare(
      `INSERT INTO rate_limits (key, points, expiresAt) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         points = CASE WHEN rate_limits.expiresAt <= ? THEN 1 ELSE rate_limits.points + 1 END,
         expiresAt = CASE WHEN rate_limits.expiresAt <= ? THEN excluded.expiresAt ELSE rate_limits.expiresAt END
       RETURNING points, expiresAt`
    ).get(key, now + windowMs, now, now) as any;
    return { points: Number(row.points), expiresAt: Number(row.expiresAt) };
  },

  resetRateLimit(key: string): void {
    const db = getSqliteDb();
    db.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
  },
};

export function closeSqliteDb(): void {
  if (sqliteDbInstance) {
    try {
      sqliteDbInstance.close();
    } catch (_) {}
    sqliteDbInstance = null;
  }
}
