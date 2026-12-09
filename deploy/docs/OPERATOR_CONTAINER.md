# 10Q Challenge — Operator Container (Phase 4.6)

This document resolves blocker **B-4** (operator path never rehearsed) and conflict **C-8** (Node.js on the host). The VPS host runs **Docker only**. Every operator tool runs in a short-lived container started by one wrapper script.

## 1. Components

| File | Role |
|---|---|
| [`deploy/operator/Dockerfile`](../operator/Dockerfile) | Image `tenq-operator:<tag>` |
| [`deploy/operator/Dockerfile.dockerignore`](../operator/Dockerfile.dockerignore) | Allow-list build context. No data, databases, env files, TLS keys, reports, tests or migration drafts. |
| [`deploy/operator/tenq-operator.js`](../operator/tenq-operator.js) | The image entrypoint: maps a command name to a script |
| [`deploy/operator/tenq-operator-host.sh`](../operator/tenq-operator-host.sh) | The host wrapper, run as root. Builds the `docker run` with only what the command needs. |
| [`scripts/operator/tenq-db.js`](../../scripts/operator/tenq-db.js) | `health`, `migrations`, `migrate`, `password-policy` |

**Image contents:**
- Node 24 (`node:24-bookworm-slim`, with `node:sqlite`);
- `postgresql-client-16` from the PostgreSQL project's signed apt repository (`pg_dump` / `pg_restore` 16, asserted at build time);
- the application's own `lib/` (schemas, migrations, TLS policy), loaded through `jiti`;
- the release `migrations/`, without drafts;
- the operator scripts;
- the commit ID in `/opt/tenq/RELEASE_COMMIT`.

It runs as **uid 1001**, the owner of the data volume.

**Verified:** the image contains no `*.env` file, TLS key, database or blocklist.

## 2. Isolation (every command)

The wrapper always applies:
- `--rm -i --user 1001:1001 --read-only` with a 256 MB `/tmp` tmpfs and an anonymous `/scratch` volume;
- `--cap-drop ALL --security-opt no-new-privileges:true --pids-limit 256 --memory 1g`;
- **network:** the internal `tenq_db` network only (no internet, no published port). The `password-blocklist` and `help` commands use `--network none`;
- **never the Docker socket.** No command can control Docker;
- **secrets:** passed by Docker from the 0600 env files at run time. Never in the image, on a command line, or in output. The tools print redacted URLs (`postgres://tenq_app@postgres:5432/tenq`).

**Mounts per command class:**

| Class | Commands | Network | Env files | Mounts |
|---|---|---|---|---|
| app | `health`, `migrations`, `password-policy`, `payu-readiness`, `credential-status`, `admin-role-remove`, `owner-create`, `owner-assign`, `owner-replace` | `tenq_db` | `app.env` | data volume `/data` (rw); `ca.crt` (ro); blocklist (ro) |
| init | `init` | `tenq_db` | `app.env` | as app, plus `/content` (ro, approved content) and `/backups` (ro) |
| migrate | `migrate` | `tenq_db` | `app.env` | as app, plus `/backups` (ro) |
| blocklist | `password-blocklist` | **none** | — | `/srv/tenq-config` at `/run/tenq-config` (rw) |
| backup | `backup <tenq-backup command>` | `tenq_db` | `postgres.env`, `backup.env` | data volume `/data` (ro; rw for `restore`), `/backups` (rw), keys (ro), `ca.crt` (ro). Options: `--restore-volume`, `--preserve-volume`, `--live-data`. The wrapper refuses the `pg_data` and `caddy` volumes. |

## 3. Build and configuration (VPS, runbook C-1)

```sh
cd /opt/tenq/app
docker build -f deploy/operator/Dockerfile --build-arg RELEASE_COMMIT=$(git rev-parse --short HEAD) -t tenq-operator:release .
install -m 0755 deploy/operator/tenq-operator-host.sh /usr/local/sbin/tenq-operator
```

`/etc/tenq-operator.conf` (root, 0600) is optional; the defaults match the runbook:
```sh
TENQ_REPO_DIR=/opt/tenq/app
TENQ_PROJECT=tenq
TENQ_OPERATOR_IMAGE=tenq-operator:release
TENQ_CONFIG_DIR=/srv/tenq-config
TENQ_BACKUP_DIR=/srv/tenq-backups
TENQ_BACKUP_KEY_DIR=/etc/tenq-backup/keys
TENQ_CONTENT_DIR=/srv/tenq-content-approved
```

**Path rule:** host paths must not contain spaces.

## 4. Commands and expected results

All commands below were rehearsed end to end by `scripts/test-deploy-stack-phase4-6.js` on a disposable stack.

**Exit codes:** `0` ok; `2` refused (nothing written); `4` unhealthy; `1` unexpected error.

| Purpose | Command | Expected |
|---|---|---|
| List commands | `tenq-operator help` | The command list |
| Banned-password file (once, **before** the stack is created) | `tenq-operator password-blocklist --out /run/tenq-config/password-blocklist.json`, then `tenq-operator password-blocklist --verify /run/tenq-config/password-blocklist.json` | Created (refuses to overwrite); `--verify` exits 0 |
| Password policy | `tenq-operator password-policy` | `"result": "OK"`, digest count, retired digests included |
| Initialization dry run | `tenq-operator init all --data-dir /data --operator "<name>" --owner-approval "<ref>" --expect-db-name tenq --expect-db-owner tenq_app --content-source /content/<export> --content-manifest /content/manifest.json` | Every check PASS, exit 0, **nothing written** |
| Initialization confirmed | `export TENQ_INIT_CONFIRM=INIT-tenq-$(date -u +%Y%m%d)`, then the same command with `--confirm`, then `unset TENQ_INIT_CONFIRM` | Every phase PASS; 10 migrations; seed coupons removed (exactly 3) |
| Initialization marker | `tenq-operator init marker <same identity args> --backup-dir /backups/backups/<BACKUP_ID> [--confirm]` | `INITIALIZATION_COMPLETED.json`; later `preflight` refused `ALREADY_INITIALIZED` |
| Health | `tenq-operator health` | `"result": "HEALTHY"`, plus role `tenq_app`, `superuser: false`, owner `tenq_app`, `tls: true`, 0 pending, coupons, `publicIdColumn: true`, at most 1 active Super Admin, marker state. Exit 4 when unhealthy. |
| Migration status | `tenq-operator migrations` | `applied` / `pending` / `unknownToRelease` |
| Migrate (new release) | `tenq-operator migrate --operator "<name>" --backup-id <id of a verified backup taken just before>`, a dry run, then with `--confirm` and `TENQ_MIGRATE_CONFIRM=MIGRATE-tenq-$(date -u +%Y%m%d)` | Refuses without a COMPLETE backup, without the marker, as a superuser or non-owner, or with unknown migrations. Applies through the application's own migration code (advisory lock) and appends to `/data/audit/operations.log.jsonl`. |
| Super Admin | `owner-create`, `owner-assign`, `owner-replace`, `credential-status`, `admin-role-remove` | See [SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md). **The application must be stopped** (the tools refuse while a SQLite `-wal` file exists). |
| PayU readiness | `tenq-operator payu-readiness --target production` | Presence-only report, exit 0 |
| Backup / restore | `tenq-operator backup <init\|backup\|verify\|status\|restore\|prune\|protect> …` | See [BACKUP_GUIDE.md](BACKUP_GUIDE.md) and [RESTORE_GUIDE.md](RESTORE_GUIDE.md) |

## 5. Never

- Mount `/var/run/docker.sock` into this or any tool container.
- Publish a port from it.
- Pass a secret as an argument.
- Run tools from the host with a host Node.js. The host has none (C-8).
- Run `owner-*` or `credential-status` while the application is running.
