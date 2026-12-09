# 10Q Challenge — Production Environment Inventory

**Release:** Phase 4.6 deployment candidate.

**Scope.** This document covers the Docker stack in `deploy/docker-compose.production.yml` on the Hostinger KVM 4 VPS. Every name was found in the code: as a `process.env` read in `frontend/` or `scripts/`, or in the compose file, the Dockerfiles, the backup, operator or scheduler tooling.

**Supersedes** the root-level `10Q_ENVIRONMENT_VARIABLES.md`. That file is git-ignored and absent from the release checkout, and it still describes "managed PostgreSQL" (conflict C-2).

**Secret values:**
- **No secret value appears in this document.**
- Every secret is generated **on the VPS** straight into its file (mode 0600).
- Never echo a secret, paste it into chat or tickets, or commit it.
- `deploy/.gitignore` excludes `env/*.env` and `tls/`.

## Where each value goes

| Source | Location |
|---|---|
| `app.env` | `deploy/env/app.env`: root-owned, 0600, git-ignored |
| `postgres.env` | `deploy/env/postgres.env`: 0600 |
| `backup.env` | `deploy/env/backup.env`: 0600 |
| `caddy.env` | `deploy/env/caddy.env`: 0600 (pre-launch gate credentials) |
| `deploy/.env` | Compose interpolation file, not secret: `TENQ_SITE_MODE`, host paths |
| `compose` | Fixed in `deploy/docker-compose.production.yml` (not secret) |
| `build-arg` | Docker build argument, compiled into the image |
| `backup.conf` | `/etc/tenq-backup/backup.conf`: root, 0600 |
| `operator.conf` | `/etc/tenq-operator.conf`: root, 0600 (paths only, no secrets) |
| `shell` | Typed by the operator for one command, never stored |

**Secure-source abbreviations**

| Abbreviation | Meaning |
|---|---|
| GEN | Generated on the VPS with `openssl rand` into the file |
| OWNER | Entered by the owner from a provider dashboard |
| FIXED | A non-secret constant |

**Validation.** The application's startup gate (`frontend/lib/config/production-env.ts`) exits with code 78 on any problem. Each message names the variable, never its value.

---

## A. Build-time (compiled into the image)

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `NEXT_PUBLIC_APP_URL` | Canonical origin: e-mail links, PayU `surl` / `furl` | **R** | build-arg, FIXED `https://10qchallenge.in` | Dockerfile build assertions; the gate requires it to equal `APP_URL`; written to `/app/BUILD_APP_URL` |
| `NEXT_PUBLIC_SITE_URL` | Kept equal to the canonical URL | O | build-arg, FIXED | No application code reads it (conflict C-6): no runtime effect |
| `NODE_IMAGE` | Base image | O | default `node:24-bookworm-slim` | The build asserts that `node:sqlite` loads |
| `RELEASE_COMMIT` (operator image) | Commit recorded in `/opt/tenq/RELEASE_COMMIT` and in initialization audit lines | **R** for the operator image | build-arg `$(git rev-parse --short HEAD)` | `tenq-prod-init` records it |

A change to either URL requires a **rebuild**.

## B. Core runtime (`app.env` unless stated)

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `NODE_ENV` | Production mode | **R** | compose `production` | Gate; preflight |
| `APP_URL` | Runtime canonical origin | **R** | FIXED `https://10qchallenge.in` | Gate: https, not local, origin only, equal to the build |
| `DATA_STORE_DIR` | Persistent store root | **R** | compose `/data` (volume `tenq_app_data`) | Gate; readiness; preflight |
| `PASSWORD_BLOCKLIST_FILE` | Private banned-password digests | **R** | compose `/run/tenq-config/password-blocklist.json` (host `/srv/tenq-config/…`) | Gate, preflight, `password-policy`; see [PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md) |
| `TRUST_PROXY_HOPS` | Client IP for rate limiting (Caddy = 1 hop) | **R** | compose `1` | — |
| `JWT_SECRET` | Session signing. Set only one of `JWT_SECRET` / `SESSION_SECRET`. | **R** | GEN `openssl rand -base64 48` | Gate: at least 32 characters, not a published value, no fallback |
| `CRON_SECRET` | Authenticates `/api/internal/cron/*` | **R** | GEN | Gate; the route returns 401 or fails closed. Used by [SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) inside the container only |
| `INTERNAL_REVALIDATION_SECRET` | HMAC for `/api/internal/cache/revalidate-outbox` | **R** | GEN | Gate |
| `COOKIE_SECURE` | Forces the `Secure` flag | O | unset, or `true` | Automatic in production for a non-loopback URL (conflict C-7) |
| `VIDEO_COMPLETION_MIN_SECONDS` / `_MIN_FRACTION` / `_FRACTION_ENFORCED` | Learning policy | O (30 / 0.8 / off) | Owner decision D8 | — |

## C. PostgreSQL (role architecture: [DATABASE_ROLES.md](DATABASE_ROLES.md))

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `DATABASE_URL` (`app.env`) | `postgresql://tenq_app:<pw>@postgres:5432/tenq`, with **no** `ssl*` parameters. It is the **non-superuser application role** and is used by the app and every operator command. | **R** | The password is GEN `openssl rand -hex 32` (no URL encoding needed) | Gate; preflight (DB `tenq`, owner `tenq_app`, not a superuser); operator `health` |
| `PGSSLROOTCERT` | CA for verify-full against host `postgres` | **R** | compose `/run/tenq-tls/ca.crt` | TLS handshake |
| `POSTGRES_USER` (`postgres.env`) | **Provisioning superuser** `tenq_dba`. Used only by the backup / restore tool and break-glass `psql`. **Never** used by the app or by `tenq-prod-init`. | **R** | FIXED `tenq_dba` | The initdb script refuses `tenq_app`; preflight refuses a superuser |
| `POSTGRES_PASSWORD` (`postgres.env`) | Its password | **R** | GEN `openssl rand -hex 32` | Never in `app.env` |
| `POSTGRES_DB` (`postgres.env`) | `tenq`. Created by the image, then owned by `tenq_app` (initdb script). | **R** | FIXED | The initdb script refuses `postgres` |
| `TENQ_APP_DB_PASSWORD` (`postgres.env`) | `tenq_app`'s password, read **once** by `deploy/postgres/initdb/10-tenq-app-role.sh` on the first start of an empty volume. **Must equal** the password in `DATABASE_URL`. | **R** | Same GEN value as in `DATABASE_URL` | At least 32 characters (the script refuses otherwise); the app connects (readiness) |
| `TENQ_APP_DB_ROLE` (`postgres.env`) | Application role name | O | default `tenq_app` | — |
| `POSTGRES_INITDB_ARGS` | scram-sha-256 for local and host connections | R | FIXED | — |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | Must never be `false` | **must be unset** | — | The gate refuses it |
| `DATABASE_SSL_CA`, `DATABASE_SSL` | Alternatives | O, unset | — | — |
| `ALLOW_PGLITE_IN_PRODUCTION` | — | **must be unset** | — | Engine policy |

**Note.** `postgres.env` is also read by the backup tool, which connects as `POSTGRES_USER`. That tool can therefore read `TENQ_APP_DB_PASSWORD`. This is accepted, because both run as root-controlled containers on the internal network. Do not copy `postgres.env` anywhere else.

## D. PayU (sequence: [PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md))

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `PAYU_ENV` | `sandbox` until the explicit live-payment authorization; then `production` | **R** | `app.env` | Gate; `payu-readiness` |
| `PAYU_MERCHANT_KEY` / `PAYU_MERCHANT_SALT` | Merchant credentials | R for `production` | OWNER, typed by the owner (`sudo nano`) after the merchant-history decision | Gate refuses sandbox or placeholder values in production |
| `PAYU_PAYMENT_URL` / `PAYU_POST_SERVICE_URL` | Endpoints | O (mode defaults) | unset | Gate refuses sandbox URLs in production |
| `PAYU_MDR_RATE_PERCENT`, `PAYU_GST_ON_MDR_PERCENT` | Reconciliation estimates | O | OWNER (merchant agreement) | — |
| `NEXT_PUBLIC_PAYU_KEY` | — | **must not be set** | — | It would expose the key to the browser |

## E. E-mail (required before the Super Admin bootstrap)

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `EMAIL_PROVIDER` | `resend` or `sendgrid` | **R before bootstrap** | `app.env` (owner decision) | A test delivery to an owner mailbox |
| `EMAIL_API_KEY` | Provider API key, send-only scope (conflict C-10) | **R with a provider** | OWNER | Never logged |
| `EMAIL_FROM` | Verified sender on the owner's domain | **R with a provider** | `app.env` | SPF / DKIM verified by the provider |
| `EMAIL_TEST_OUTBOX`, `EMAIL_TEST_FAIL_TO` | Test runners only | **must be unset** | — | — |

## F. Caddy pre-launch gate (`caddy.env` and `deploy/.env`)

| Variable | Purpose | Req. | Source | Validation |
|---|---|---|---|---|
| `TENQ_SITE_MODE` (`deploy/.env`) | `prelaunch` (default: Basic-Auth gate) or `public` | O (default `prelaunch`) | Set to `public` **only** by the public-launch authorization | `docker compose config` shows the mounted `gate-*.caddy` |
| `TENQ_PRELAUNCH_USER` (`caddy.env`) | Gate user name | **R while pre-launch** | OWNER | Caddy refuses to start without the hash |
| `TENQ_PRELAUNCH_PASSWORD_HASH` (`caddy.env`) | bcrypt hash (`caddy hash-password`, typed at the prompt), **single-quoted**: `'$2a$14$...'` | **R while pre-launch** | OWNER | Caddy refuses an unset hash (fail closed, tested). An unquoted hash is corrupted by Compose `$` interpolation when its salt starts with a letter: Caddy then starts but rejects every login. A salt starting with a digit, `.` or `/` survives by chance, so a working login does not prove the quoting. Unquoted, Compose also prints the hash text in a `The "…" variable is not set` warning on every command, leaking it into terminal and CI logs. Check the quoting with the `grep -Ec` command in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) B-8 (must print `1`). |

## G. Backup tooling ([BACKUP_GUIDE.md](BACKUP_GUIDE.md))

| Variable | Purpose | Req. | Source |
|---|---|---|---|
| `BACKUP_ENCRYPTION_KEY_FILE` | `/run/tenq-backup-keys/backup.key` | **R** | `backup.env`. The key is created by `tenq-backup-host.sh keygen`; the owner keeps an offline copy. |
| `BACKUP_REQUIRE_ENCRYPTION` | `true` | **R** | `backup.env` |
| `BACKUP_RETAIN_DAILY` / `_WEEKLY` / `_MONTHLY` | 7 / 5 / 12 | O | `backup.env` |
| `BACKUP_PG_RESTORE_OWNER` | Owner role for restored databases (Phase 4.6). The default is the owner recorded in the manifest (`tenq_app`). | O | `backup.env`, or `--pg-owner` |
| `TENQ_REPO_DIR` / `TENQ_BACKUP_DIR` / `TENQ_BACKUP_KEY_DIR` | `/opt/tenq/app`, `/srv/tenq-backups`, `/etc/tenq-backup/keys` | **R** | `backup.conf`. The backup directory default is now `/srv/tenq-backups` in compose too (conflict C-4). |
| `TENQ_OFFSITE_CMD` | Off-site copy command | **R before public launch** | `backup.conf`, OWNER |

## H. Operator container ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)) and scheduler ([SCHEDULED_JOBS.md](SCHEDULED_JOBS.md))

| Variable | Purpose | Req. | Source |
|---|---|---|---|
| `TENQ_REPO_DIR`, `TENQ_PROJECT` (`tenq`), `TENQ_OPERATOR_IMAGE` (`tenq-operator:release`), `TENQ_CONFIG_DIR`, `TENQ_BACKUP_DIR`, `TENQ_BACKUP_KEY_DIR`, `TENQ_CONTENT_DIR` | Wrapper paths | defaults suit the runbook | `/etc/tenq-operator.conf` |
| `TENQ_INIT_CONFIRM` | `INIT-tenq-<YYYYMMDD UTC>` | typed for one confirmed `init` | shell |
| `TENQ_MIGRATE_CONFIRM` | `MIGRATE-tenq-<YYYYMMDD UTC>` | typed for one confirmed `migrate` | shell |
| `TENQ_REPLACE_CONFIRM` | `REPLACE-OWNER-<old id>-<YYYYMMDD UTC>` | typed for one confirmed `owner-replace` | shell |
| `TENQ_JOBS_LOG`, `TENQ_JOBS_STATE`, `TENQ_JOBS_LOCKDIR`, `TENQ_JOBS_RETRY_DELAYS` | Scheduler paths and retry policy | defaults `/var/log/tenq-jobs.log`, `/var/lib/tenq-jobs`, `/run/lock`, `"10 30"` | cron file |

## I. Must be absent in production

- `SETUP_ADMIN_SECRET` (legacy bootstrap route; conflict C-12);
- `LOCAL_PRODUCTION_REHEARSAL`;
- `ALLOW_PGLITE_IN_PRODUCTION`;
- `DATABASE_SSL_REJECT_UNAUTHORIZED`;
- `NEXT_PUBLIC_PAYU_KEY`;
- `NODE_APP_INSTANCE` (other than `0`);
- `TEST_DATABASE_MODE`, `TEST_SQLITE_PATH`, `TEST_PGLITE_DIR`, `TEST_ENV_ROOT`;
- `EMAIL_TEST_*`;
- `CONFIRM_MIGRATION`, `CONFIRM_ROLLBACK`;
- `TARGET_ENV`, `FEATURE13_*`.

`CONTENT_DATA_STORE_DIR` may only equal `DATA_STORE_DIR`.

## J. Non-environment items

| Item | Location | Secret? |
|---|---|---|
| PostgreSQL CA certificate | `deploy/tls/ca.crt` (0644) | No |
| PostgreSQL CA private key | Generated, then **moved off the server** into the vault | **Yes** |
| PostgreSQL server certificate / key | `deploy/tls/server.crt` (0644) / `server.key` (0600). SAN `DNS:postgres`. | key: **Yes** |
| Backup encryption key | `/etc/tenq-backup/keys/backup.key` (uid 1001, 0600) and an owner offline copy | **Yes** |
| Banned-password digests | `/srv/tenq-config/password-blocklist.json` (uid 1001, 0600) | Confidential |
| ACME contact e-mail | `deploy/Caddyfile` global `email` (optional; use a role mailbox) | No |

## K. Pre-start check (prints names and modes, never values)

```sh
cd /opt/tenq/app
sudo awk -F= '/^[A-Z_]+=/{print FILENAME": "$1 (length($2)>0?" = set":" = EMPTY")}' deploy/env/app.env deploy/env/postgres.env deploy/env/backup.env deploy/env/caddy.env
sudo stat -c '%a %U %n' deploy/env/*.env deploy/tls/server.key /srv/tenq-config/password-blocklist.json
docker compose -f deploy/docker-compose.production.yml --project-name tenq config --quiet && echo COMPOSE_OK
```

**Expected:**
- every required variable shows `= set` (the PayU keys may stay EMPTY while `PAYU_ENV=sandbox`);
- every secret file has mode `600`;
- `COMPOSE_OK` is printed.
