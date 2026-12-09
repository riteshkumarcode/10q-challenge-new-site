# 10Q Challenge — Super Admin Bootstrap, Pre-Launch Replacement and Recovery

**Scope.** This document covers the owner account (the single Super Admin): its first creation, a pre-launch replacement when the wrong person or mailbox was used, and post-launch recovery.

**Supersedes** the git-ignored `10Q_SUPER_ADMIN_BOOTSTRAP_DESIGN.md` for operations.

**Tools.** All tools run through the operator container ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)):

| Wrapper command | Script |
|---|---|
| `owner-create` | `create-owner-admin.js` |
| `owner-assign` | `assign-admin-role.js` |
| `owner-replace` | `replace-owner-admin.js` |
| `credential-status` | `set-credential-status.js` |
| `admin-role-remove` | `remove-admin-role.js` |

**Rules for every tool:**
- It is a **dry run by default**; `--confirm` applies the change.
- It requires the **application stopped** (`$DC stop app`) and refuses while a SQLite `-wal` file exists.
- It writes nothing when it refuses (exit 2).
- It never prints a password, token or hash.
- It writes an append-only `admin_activity_logs` row for every change.

**DB path.** In every command below, `DB=/data/database/10q_auth_dev.db`.

## 1. Prerequisites

- **Initialization complete**, including the marker ([INITIALIZATION.md](INITIALIZATION.md)).
- **E-mail delivery working** (blocker B-5). `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM` are set, and the sender domain is verified. The owner proves control of the mailbox through the e-mailed reset link. There is **no other way** to set the first password.
- **The owner can reach the site.** With public DNS and the pre-launch gate ([PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md)), the owner uses the gate credentials. The reset link in the e-mail points at `https://10qchallenge.in/…`, behind the same gate.
- **Out-of-band identity verification** of the named person is recorded: method, date, verifier. No copy of any ID document is kept.
- **Do not restore a backup into the live volume before the bootstrap.** Every restore writes `RESTORED_FROM_BACKUP_<id>.json`, which closes first-time bootstrap (tested). Restore rehearsals before the bootstrap go to a **separate** volume ([RESTORE_GUIDE.md](RESTORE_GUIDE.md) §2).

## 2. First bootstrap (runbook D-7)

1. **Create the account offline** (app stopped):
   ```sh
   tenq-operator owner-create --db $DB --email "<owner mailbox>" --full-name "<name>" --operator "<operator>"
   tenq-operator owner-create --db $DB --email "<owner mailbox>" --full-name "<name>" --operator "<operator>" --confirm
   ```
   **Expect:** the plan `mode: FIRST_ADMIN`, role `ADMIN`, `adminRole: null`, `RESET_REQUIRED`, no usable password. Then the audit row `OWNER_ADMIN_CREATED_OFFLINE`. Note the new account id.

   **Refusals:**
   - test or `.local` domains;
   - an existing e-mail address;
   - any existing administrator;
   - bootstrap already closed (§6).
2. **Mailbox proof.** Run `$DC start app`. The owner opens `/forget-password`, receives the e-mail (single-use, 30 minutes) and sets a **new, unique** password. A blocklisted or weak password gets the generic "not allowed" message.
3. **Verify and log in.** The owner completes `/verifymail` and logs in once.
4. **Assign the role** (`$DC stop app`):
   ```sh
   tenq-operator owner-assign --db $DB --user-id <id> --email "<owner mailbox>" --role SUPER_ADMIN --operator "<operator>" --owner-confirmed-mailbox
   ```
   Run it as a dry run, then again with `--confirm`.

   **Gates:**
   - no active Super Admin exists;
   - id and e-mail match;
   - `credentialStatus` is clear (the reset happened);
   - the password changed after the exposure cut-off;
   - a fresh login exists;
   - no stale session;
   - no retired password remains in `scripts/`.

   **Effect:** `BOOTSTRAP_COMPLETED.json` is written next to the database ([BOOTSTRAP_MARKER.md](BOOTSTRAP_MARKER.md)).
5. **Verify closure:** `tenq-operator owner-create --db $DB --email "<another mailbox>" --full-name X --operator "<operator>"`. **Expect:** `bootstrap already completed`, exit 2.
6. Run `$DC start app`. Further administrators are invited by the Super Admin through the audited Roles screen.

## 3. One active Super Admin

There is at most one active Super Admin:
- `owner-assign` refuses while any active Super Admin exists;
- `owner-replace` refuses when another active administrator exists;
- operator `health` reports UNHEALTHY with more than one active Super Admin;
- the Roles screen is audited.

Tested: after replacement and re-assignment, exactly one active Super Admin remains, and a further offline assignment is refused.

## 4. Pre-launch replacement (wrong person or mailbox) — `owner-replace`

**When to use it.** The owner account was created, and possibly already assigned Super Admin, for the wrong person or mailbox, and **no real activity exists yet**.

**Effect.** It replaces the sole owner account **without deleting anything**.

**It refuses (nothing written) when:**
- the old account is not the only active administrator, or id and e-mail do not match;
- **any real activity exists**:
  - any non-administrator account;
  - any row in a `commerce.*` table (except the coupon catalogue and the migration ledger) or a `learning.*` table, checked live in PostgreSQL;
  - any record in `test-attempts.json`, `doubts.json` or `notification-outbox.json`;
  - an unreadable store;
- the activity check itself fails (PostgreSQL unreachable). It never assumes "empty";
- the new mailbox is invalid, a test domain, or already registered;
- an input is missing: reason, identity verification, owner approval, operator;
- `--confirm` is given without the typed token;
- the application is running.

**Important:** a single PayU **sandbox** acceptance order is "activity". Replace the owner **before** any acceptance order. After that, use §5.

**Procedure** (owner present, app stopped, verified backup taken just before):
```sh
tenq-operator owner-replace --db $DB --old-user-id <id> --old-email "<wrong account e-mail>" \
  --new-email "<verified owner mailbox>" --new-full-name "<name>" --reason "<why>" \
  --identity-verification "<identity check ref>" --owner-approval "<signed approval ref>" --operator "<operator>"
export TENQ_REPLACE_CONFIRM=REPLACE-OWNER-<id>-$(date -u +%Y%m%d)      # typed by the operator
tenq-operator owner-replace <same arguments> --confirm
unset TENQ_REPLACE_CONFIRM
```

**Effect** (one transaction):
- **Old account.** `isActive=0`, `adminRole=NULL`, `credentialStatus=COMPROMISED` with reason `REPLACED_BEFORE_LAUNCH: …`, and sessions revoked. The row, its password hash and its audit history are **kept**.
- **New account.** `ADMIN`, no role, unusable password, `RESET_REQUIRED`, UUIDv7 `publicId`.
- **Audit rows.** `OWNER_ADMIN_REPLACED_BEFORE_LAUNCH`, which records the identity-verification and approval references, and `OWNER_ADMIN_CREATED_OFFLINE`.
- **Replacement record.** `BOOTSTRAP_REPLACEMENT_<ts>.json` (0600) is written next to the database. It closes first-time bootstrap; an existing `BOOTSTRAP_COMPLETED.json` stays **unchanged** as history. The backup tool captures the record, and the bootstrap state stays `consistent`.

**Then:** run steps 2–5 of §2 for the successor.
- If a marker already existed, `owner-assign` writes a `BOOTSTRAP_RECOVERY_*` record.
- Otherwise it writes the marker.
- The replaced account can never be assigned again: it is deactivated.

Tested by `scripts/test-owner-replacement-phase4-6.js` (27 checks, synthetic identities, real disposable PostgreSQL for the activity gate).

## 5. Post-launch recovery (separately audited procedure)

**When to use it.** After any real activity: a lost, compromised or departed Super Admin. **This is never `owner-replace`.**

**Before you start:**
- an incident record `INC-…` exists;
- owner approval is signed;
- identity verification of the successor is done;
- a verified backup is taken;
- the application is stopped.

**Steps:**
1. Back up and record: `sh /opt/tenq/app/deploy/backup/tenq-backup-host.sh backup --protect --label incident-<ref>`.
2. **Neutralise the old credential:**
   ```sh
   tenq-operator credential-status --db $DB --user-id <old> --email "<old>" --status COMPROMISED --reason "<incident>" --operator "<op>" [--confirm]
   ```
   Login is refused, sessions are rejected and revoked, and the audit row `CREDENTIAL_STATUS_SET_OFFLINE` is written.
3. **Remove the role:**
   ```sh
   tenq-operator admin-role-remove --db $DB --user-id <old> --email "<old>" --reason "<incident>" --operator "<op>" --recovery --incident <INC> [--confirm]
   ```
   The last-Super-Admin guard is overridden only with `--recovery --incident` for a COMPROMISED or deactivated account. It writes `ADMIN_ROLE_REMOVED_OFFLINE`.
4. **Successor.** If the successor has no account:
   ```sh
   tenq-operator owner-create --db $DB --email "<successor>" --full-name "<name>" --operator "<op>" --recovery --incident <INC> [--confirm]
   ```
   This requires a closed bootstrap (marker, restore record or replacement record). If the successor is an existing administrator, skip this step.
5. Mailbox proof, then `owner-assign` (§2 steps 2–4). This writes `BOOTSTRAP_RECOVERY_<ts>.json`; the marker is never rewritten.
6. Run operator `health` and expect at most one active Super Admin. Close the incident record.

## 6. What closes first-time bootstrap

Any one of these files next to the database closes first-time bootstrap: `BOOTSTRAP_COMPLETED.json`, `RESTORED_FROM_BACKUP_*.json` or `BOOTSTRAP_REPLACEMENT_*.json`.

Both `scripts/lib/bootstrap-marker.js` and the application (`frontend/lib/auth/bootstrap-state.ts`) recognise all three. Once bootstrap is closed, only §5 can create an owner account. See [BOOTSTRAP_MARKER.md](BOOTSTRAP_MARKER.md).
