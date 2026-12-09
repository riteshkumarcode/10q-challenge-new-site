# 10Q Challenge — Backup Guide (configuration and daily operation)

**Who it is for:** the operator on the VPS.

**Supersedes** these root-level documents, which are git-ignored and absent from the release checkout (conflict C-14):
- `10Q_BACKUP_CONFIGURATION.md`;
- `10Q_BACKUP_OPERATIONS_RUNBOOK.md`.

**Restore:** see [RESTORE_GUIDE.md](RESTORE_GUIDE.md).

## 1. Components

| Piece | File | Role |
|---|---|---|
| Backup tool | `scripts/backup/tenq-backup.js` | `init`, `keygen`, `backup`, `verify`, `status`, `restore`, `prune`, `protect` |
| Tool image | `deploy/backup/Dockerfile` | PostgreSQL 16 client + Node 24, uid 1001, no data or secrets |
| Compose service | `backup` (profile `backup`) in the production compose file | Never started by `up`; run on demand |
| Host wrapper | `deploy/backup/tenq-backup-host.sh` | Configuration checks, the daily cycle, optional quiesce, optional off-site copy |
| Schedule | `deploy/backup/cron.example` → `/etc/cron.d/tenq-backup` | 02:15 daily; health at 07:30 and 19:30 |
| Tool settings | `deploy/env/backup.env` (from the example, 0600) | Key path, encryption requirement, retention |
| Host settings | `/etc/tenq-backup/backup.conf` (root, 0600) | Destination, key directory, off-site command |

**Alternative.** The same tool is also available as `tenq-operator backup …` ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)), with identical arguments.

**Database role.** The backup connects as `POSTGRES_USER` (`tenq_dba`) over verified TLS ([DATABASE_ROLES.md](DATABASE_ROLES.md)). Since Phase 4.6, the manifest records the database owner (`tenq_app`), and a restore recreates every object owned by that role.

## 2. Owner decisions and inputs (none are assumed; the tools refuse until they exist)

1. **Destination** `TENQ_BACKUP_DIR=/srv/tenq-backups`: uid 1001, mode 0700. It sits outside the Docker volumes, ideally on a separate disk or mount. This is also the compose default now (conflict C-4).
2. **Encryption key** `TENQ_BACKUP_KEY_DIR/backup.key`. Create it once with `keygen`, then make an **offline copy** held by the owner. Two people must know where it is kept. Without the key, encrypted backups cannot be restored.
3. **Off-site copy** `TENQ_OFFSITE_CMD`. This is **required before public launch** (blocker B-8). It can be any owner-configured command that copies the directory given as `$1`, for example `rclone copy` or `restic backup`. Its credentials live in a root-only 0600 file. Only encrypted backups leave the server.
4. **Retention** `BACKUP_RETAIN_DAILY` / `WEEKLY` / `MONTHLY`: 7 / 5 / 12.
5. **Alert routing** for syslog tag `tenq-backup` ([SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) §4).

## 3. One-time setup (runbook B-4, B-9, C-4)

```sh
install -d -o 1001 -g 1001 -m 0700 /srv/tenq-backups
install -d -m 0755 /etc/tenq-backup && install -d -o 1001 -g 1001 -m 0700 /etc/tenq-backup/keys
install -m 0600 /dev/null /etc/tenq-backup/backup.conf
cat > /etc/tenq-backup/backup.conf <<'EOF'
TENQ_REPO_DIR=/opt/tenq/app
TENQ_BACKUP_DIR=/srv/tenq-backups
TENQ_BACKUP_KEY_DIR=/etc/tenq-backup/keys
TENQ_OFFSITE_CMD=""
EOF
cd /opt/tenq/app && cp deploy/env/backup.env.example deploy/env/backup.env && chmod 600 deploy/env/backup.env
H="sh /opt/tenq/app/deploy/backup/tenq-backup-host.sh"
$H keygen      # "key created"; then make the OFFLINE copy (never print it)
$H init        # backup layout
$H check       # "configuration OK … off-site: NOT configured" until F-3
```

After initialization: `$H daily`, then `$H health` (`STATUS=OK`), then install the cron (`install -m 0644 deploy/backup/cron.example /etc/cron.d/tenq-backup`).

## 4. Daily cycle (`$H daily`, cron 02:15)

The cycle runs these steps in order:
1. configuration check;
2. `backup --tier daily`: PostgreSQL `pg_dump` (one snapshot), SQLite through the online-backup API, JSON stores and files; encrypted and published atomically; prints `BACKUP_ID=<id>`;
3. `verify`: manifest, `SHA256SUMS`, `COMPLETE`, HMAC;
4. `prune --apply`: protected, incomplete and latest backups are never deleted;
5. the off-site copy, if configured.

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | OK |
| `1` | backup failed |
| `2` | refused (configuration) |
| `3` | verification failed |
| `5` | off-site copy failed |

The log is `/var/log/tenq-backup.log`, plus syslog `tenq-backup`.

`$H daily --quiesce` stops `app` during the backup and always restarts it. Use it before risky maintenance or after orphan warnings.

## 5. Health and weekly check

**Health:** `$H health` runs `status --deep`. It prints `STATUS=OK latest=<id> age=<h>` (exit 0) or `STATUS=UNHEALTHY …` (exit 4). Exit 4 means one of:
- no complete backup;
- the latest backup is older than 26 h;
- an interrupted staging directory exists;
- the latest backup fails verification.

**Weekly:**
- `$H status`;
- `df -h /srv/tenq-backups` (keep more than 3× the latest backup free);
- `grep -c WARNING /var/log/tenq-backup.log`.

## 6. On-demand

| Need | Command |
|---|---|
| Before a release or migration (kept forever) | `$H backup --protect --label before-<release>` |
| Verify one backup | `$H verify --backup <id>` |
| Protect / unprotect | `$H protect --backup <id>` / `… --off` |
| Retention preview / apply | `$H prune` / `$H prune --apply` |

**Always take a protected backup before deploying a release with a schema migration.** An older application cannot restore a newer schema; verification reports `INCOMPATIBLE`. Operator `migrate` refuses without a completed backup id.

## 7. Failure response

| Symptom | Action |
|---|---|
| `REFUSED: configuration … not found` / destination missing | Mount or create it as in §3. Never point it into `/var/lib/docker` or the data volume. |
| `REFUSED: Encryption key required` | Fix `BACKUP_ENCRYPTION_KEY_FILE` / `TENQ_BACKUP_KEY_DIR`. **Never disable encryption.** |
| `another backup holds the lock` | Check `docker ps`. If no backup is running and the lock is older than 6 h: `$H backup --break-stale-lock`. |
| `pg_dump exited …` | Check `$DC ps postgres`, `deploy/tls/ca.crt` and `postgres.env`. |
| `SQLite integrity_check failed` | **Stop and escalate.** Protect the last good backup, then follow the restore guide. |
| `VERIFY FAILED` right after a backup | Check `dmesg` / `df`, then rerun. Keep the failed backup for diagnosis. |
| Interrupted backup in staging | Fix the cause, then delete that **single** `.staging/<id>.partial`. |
| Orphan WARNING | Run `$H daily --quiesce` once. If the warning persists, investigate. |
| Off-site copy failed (exit 5) | The local backup is complete. Fix the provider; the next run copies again. |
| Disk full | Reduce retention or add storage. Never delete PROTECTED backups without the owner's decision. |

**Never:**
- edit files inside a backup;
- delete backups by hand (except one `.partial` after diagnosis);
- copy unencrypted backups off the server;
- keep the only key copy next to the backups.

## 8. What backups contain, and what they never contain

**Contained:** all platform data, which is why encryption and mode 0700 matter:
- accounts and password **hashes**;
- orders and payments;
- learning data;
- content;
- the bootstrap marker and its records.

**Never contained:**
- PostgreSQL passwords, `DATABASE_URL`, `JWT_SECRET`, `CRON_SECRET`, `INTERNAL_REVALIDATION_SECRET`;
- the PayU key and salt;
- TLS private keys;
- the backup key.

The owner keeps these separately in the vault: `deploy/env/*.env`, `deploy/tls/*` (the CA key off the server) and the backup key.

## 9. Encryption

- **Format:** AES-256-GCM per file. The manifest is authenticated with HMAC-SHA256; only a key id is recorded.
- **Key rotation:** create a new key, switch `BACKUP_ENCRYPTION_KEY_FILE`, and keep the old key until every backup made with it has expired.

## 10. Monthly restore drill

Restore the latest backup into a **throw-away** volume and database ([RESTORE_GUIDE.md](RESTORE_GUIDE.md) §3). Record the duration (the real RTO), then drop the drill database and volume.
