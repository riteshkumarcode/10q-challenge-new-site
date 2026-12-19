#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — operator container entry point (Phase 4.6). Maps one command to one existing,
// tested release tool; adds no logic of its own. Arguments are passed through unchanged; every tool
// keeps its own dry-run default, confirmation token and refusals. Started by tenq-operator-host.sh.
// ==============================================================================
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');

const S = (rel) => path.join('/opt/tenq/scripts', rel);
const COMMANDS = {
  health:              [S('operator/tenq-db.js'), 'health'],
  migrations:          [S('operator/tenq-db.js'), 'migrations'],
  migrate:             [S('operator/tenq-db.js'), 'migrate'],
  'password-policy':   [S('operator/tenq-db.js'), 'password-policy'],
  'password-blocklist':[S('password-blocklist.js')],
  init:                [S('prod-init/tenq-prod-init.js')],
  'owner-create':      [S('create-owner-admin.js')],
  'owner-assign':      [S('assign-admin-role.js')],
  'owner-replace':     [S('replace-owner-admin.js')],
  'credential-status': [S('set-credential-status.js')],
  'admin-role-remove': [S('remove-admin-role.js')],
  'payu-readiness':    [S('check-payu-readiness.js')],
  backup:              [S('backup/tenq-backup.js')],
  'question-series-migrate': [S('migrate-question-test-series.js')],
  'legacy-site-import': [S('legacy-site-import.js')],
  'academic-upgrade':  [S('academic-upgrade.js')],
  'test-series-upgrade': [S('test-series-upgrade.js')],
};

const HELP = `10Q operator container (release ${require('fs').existsSync('/opt/tenq/RELEASE_COMMIT') ? require('fs').readFileSync('/opt/tenq/RELEASE_COMMIT', 'utf8').trim() : 'unknown'})
  health                       read-only health: roles, TLS, migrations, auth store, bootstrap marker, blocklist
  migrations                   registry vs applied migrations (read-only)
  migrate ...                  apply a new release's migrations to an initialized database (dry run by default)
  password-policy              validate PASSWORD_BLOCKLIST_FILE (digest count only)
  password-blocklist ...       create (--out) or verify (--verify) the blocklist file
  init <phase> ...             tenq-prod-init (dry run by default)
  owner-create ...             create-owner-admin (first owner; dry run by default)
  owner-assign ...             assign-admin-role (SUPER_ADMIN; dry run by default)
  owner-replace ...            replace-owner-admin (pre-launch only; dry run by default)
  credential-status ...        set-credential-status
  admin-role-remove ...        remove-admin-role
  payu-readiness ...           check-payu-readiness (presence only)
  backup <sub> ...             tenq-backup (status | backup | verify | restore | prune | protect | init)
  question-series-migrate ...  one-time Course -> Test Series -> Question data migration (dry run by default)
  legacy-site-import ...       add the legacy website's blogs and course pages (dry run by default)
  academic-upgrade inventory   read-only academic inventory (stores, foreign keys, placement mapping, topic progress)
  academic-upgrade backfill .. origin placement rows for every chapter / topic (dry run by default)
  test-series-upgrade inventory  read-only Test Series inventory (plan, problems, exam mapping, entitlements)
  test-series-upgrade backfill . migrated individual tests + course bundles (dry run by default)
See deploy/docs/OPERATOR_CONTAINER.md.`;

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); process.exit(0); }
const target = COMMANDS[cmd];
if (!target) { console.error(`[REFUSED] unknown command "${cmd}"\n${HELP}`); process.exit(2); }
const r = spawnSync(process.execPath, [...target, ...rest], { stdio: 'inherit', cwd: '/opt/tenq', env: process.env });
process.exit(r.status === null ? 1 : r.status);
