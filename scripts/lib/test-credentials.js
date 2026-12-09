'use strict';
// ==============================================================================
// 10Q CHALLENGE — test credentials (Phase 3.1C)
// Location: scripts/lib/test-credentials.js
//
// No test, verification or seed script may contain a password. Every credential a script uses
// comes from here, and here it comes from exactly one of:
//
//   1. environment variables  TEST_<ACCOUNT>_PASSWORD (and optionally TEST_<ACCOUNT>_EMAIL);
//   2. the isolated acceptance environment's generated, git-ignored credentials file
//      (isolated_acceptance_env/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json, written by
//      scripts/rotate-and-anonymize-isolated.js / scripts/prepare-isolated-acceptance-env.js),
//      or the file named by TEST_CREDENTIALS_FILE;
//   3. for accounts a suite creates itself during one run: a password generated at random for
//      that process (`runPassword`), never stored anywhere.
//
// If none is available the getter THROWS (fail closed); there is no default password.
//
// Test identities are synthetic (@10qacceptance.local) or owner-designated test identities
// (identity-policy.json). The real administrator mailbox is refused as a test identity, and a
// password with the shape of the retired shared test passwords is refused, so a suite can never
// log in to the real application database with a credential it was given here.
// ==============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..', '..');
const DEFAULT_CREDENTIALS_FILE = path.join(REPO, 'isolated_acceptance_env', 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');

// account key -> env prefix, key in the credentials file, default email
const ACCOUNTS = Object.freeze({
  admin: { env: 'TEST_ADMIN', fileKey: 'admin', email: 'test.admin@10qacceptance.local' },
  faculty: { env: 'TEST_FACULTY', fileKey: 'faculty', email: 'test.faculty@10qacceptance.local' },
  student: { env: 'TEST_STUDENT', fileKey: 'student', email: 'test.student@10qacceptance.local' },
  // Owner-designated test identity (identity-policy.json designatedTestIdentities, ID 8).
  designatedStudent: { env: 'TEST_DESIGNATED_STUDENT', fileKey: 'standardStudent', email: 'test.student@10qchallenge.in', fixedEmail: true },
  secondStudent: { env: 'TEST_SECOND_STUDENT', fileKey: 'secondStudent', email: 'test.student2@10qchallenge.in', fixedEmail: true },
  isolationStudent: { env: 'TEST_ISOLATION_STUDENT', fileKey: 'isolationStudent', email: 'student.isolation.test@example.com', fixedEmail: true },
  zeroEnrollmentStudent: { env: 'TEST_ZERO_ENROLLMENT_STUDENT', fileKey: 'zeroEnrollmentStudent', email: 'student.zero.enrollment@example.com', fixedEmail: true },
});

// Real (non-test) mailboxes that must never be used as a test identity.
const FORBIDDEN_TEST_EMAILS = Object.freeze(['admin@10qchallenge.in']);
// Shape of the retired shared test passwords (the values themselves are not kept anywhere).
const RETIRED_SHARED_PASSWORD_SHAPE = /^(Admin|Faculty|Student)Pass/i;

class MissingTestCredentialError extends Error {
  constructor(message) { super(`[TEST CREDENTIALS] ${message}`); this.name = 'MissingTestCredentialError'; }
}

/** Random password satisfying the application's strength rule (letters + digits, >= 8). */
function generateTestPassword(prefix = 'Tst') {
  return `${prefix}_${crypto.randomBytes(18).toString('base64url')}_9z`;
}

function credentialsFilePath(env = process.env) {
  return env.TEST_CREDENTIALS_FILE ? path.resolve(env.TEST_CREDENTIALS_FILE) : DEFAULT_CREDENTIALS_FILE;
}

function readCredentialsFile(env = process.env) {
  const file = credentialsFilePath(env);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : null;
  } catch {
    return null;
  }
}

function assertUsableCredential(account, email, password) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) throw new MissingTestCredentialError(`no email for test account "${account}"`);
  if (FORBIDDEN_TEST_EMAILS.includes(e)) {
    throw new MissingTestCredentialError(`"${account}" resolves to a real administrator mailbox; test suites must use a synthetic test identity`);
  }
  if (typeof password !== 'string' || password.length < 12 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new MissingTestCredentialError(`password for test account "${account}" is missing or too weak (>= 12 chars, letters and digits)`);
  }
  if (RETIRED_SHARED_PASSWORD_SHAPE.test(password)) {
    throw new MissingTestCredentialError(`password for test account "${account}" has the shape of a retired shared test password; regenerate the isolated credentials`);
  }
}

/**
 * Credentials for a named test account. Throws MissingTestCredentialError when no generated
 * credential is configured (environment or credentials file). Never returns a default password.
 */
function getTestCredentials(account, env = process.env) {
  const spec = ACCOUNTS[account];
  if (!spec) throw new MissingTestCredentialError(`unknown test account "${account}" (known: ${Object.keys(ACCOUNTS).join(', ')})`);
  let email = spec.email;
  let password = env[`${spec.env}_PASSWORD`];
  let source = 'environment';
  if (!spec.fixedEmail && env[`${spec.env}_EMAIL`]) email = env[`${spec.env}_EMAIL`];
  if (!password) {
    const fromFile = (readCredentialsFile(env) || {})[spec.fileKey];
    if (fromFile && fromFile.password) {
      password = fromFile.password;
      if (!spec.fixedEmail && fromFile.email && !env[`${spec.env}_EMAIL`]) email = fromFile.email;
      source = credentialsFilePath(env);
    }
  }
  if (!password) {
    throw new MissingTestCredentialError(
      `no credential configured for test account "${account}". Set ${spec.env}_PASSWORD, or generate the isolated ` +
      `acceptance credentials (node scripts/rotate-and-anonymize-isolated.js) so that ${path.relative(REPO, credentialsFilePath(env))} ` +
      `contains accounts.${spec.fileKey}. Test suites have no built-in password.`
    );
  }
  assertUsableCredential(account, email, password);
  return Object.freeze({ account, email, password, source });
}

let runPasswordCache = null;
/** Per-process random password for accounts a suite registers and then logs in to itself. */
function getRunPassword() {
  if (!runPasswordCache) runPasswordCache = generateTestPassword('Run');
  return runPasswordCache;
}

/** Password of a known test account by email; accounts created during this run use runPassword. */
function passwordFor(email) {
  const e = String(email || '').trim().toLowerCase();
  for (const key of Object.keys(ACCOUNTS)) {
    if (ACCOUNTS[key].email === e || (key === 'admin' && getTestCredentials('admin').email.toLowerCase() === e)) {
      return getTestCredentials(key).password;
    }
  }
  return getRunPassword();
}

/**
 * Lazy accessor used by the suites: `TEST_CREDS.admin.email`, `TEST_CREDS.admin.password`,
 * `TEST_CREDS.runPassword`, `TEST_CREDS.passwordFor(email)`. A credential is resolved (and may
 * throw) only when a suite actually uses it.
 */
const TEST_CREDS = {};
for (const key of Object.keys(ACCOUNTS)) {
  Object.defineProperty(TEST_CREDS, key, { enumerable: true, get: () => getTestCredentials(key) });
}
Object.defineProperty(TEST_CREDS, 'runPassword', { enumerable: true, get: getRunPassword });
TEST_CREDS.passwordFor = passwordFor;
Object.freeze(TEST_CREDS);

module.exports = {
  TEST_CREDS,
  ACCOUNTS,
  FORBIDDEN_TEST_EMAILS,
  RETIRED_SHARED_PASSWORD_SHAPE,
  DEFAULT_CREDENTIALS_FILE,
  MissingTestCredentialError,
  generateTestPassword,
  getTestCredentials,
  getRunPassword,
  passwordFor,
  credentialsFilePath,
  assertUsableCredential,
};
