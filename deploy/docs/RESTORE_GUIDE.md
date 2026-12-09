# 10Q Challenge — Restore Guide

**Who it is for:** the operator restoring the platform, or part of it, from a backup. Read §1 before typing anything.

**Supersedes** the git-ignored root `10Q_RESTORE_OPERATIONS_RUNBOOK.md` (conflict C-14).

**Phase 4.6 behaviour:**
- **Role split.** Restored databases and every object in them are owned by the application role `tenq_app` ([DATABASE_ROLES.md](DATABASE_ROLES.md)).
- **Bootstrap closure** (it supersedes the Phase 4.3 statement, conflict C-11). Every restore writes `RESTORED_FROM_BACKUP_<id>.json`, which permanently closes first-time Super Admin bootstrap for that data directory. Recovery stays possible ([SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §5).

**Shell helpers.** Two equivalent ways to run the tool. Use one consistently:

```sh
cd /opt/tenq/app
DC="docker compose -f deploy/docker-compose.production.yml --project-name tenq"
# (a) compose backup service:
T="$DC --profile backup run --rm --no-deps -T"        # + extra -v mounts, then: backup <tool args>
# (b) operator container (rehearsed end to end in Phase 4.6):
#     tenq-operator [--restore-volume V] [--preserve-volume V] [--live-data] backup <tool args>
```

## 1. Rules (enforced by the tool)

1. **Verification first.** The tool checks markers, checksums, HMAC and key id, completeness, and version compatibility. A corrupted, incomplete, interrupted or newer-schema backup is **refused**.
2. **Isolated by default.** The tool writes only into an explicit new or empty `--data-target` and a **database that does not exist yet** (`--pg-target-db`).
3. **Identity and money travel together.** Accounts, orders, payments, enrolments, learning data and student files come from **one** backup, or not at all. The only partial restore is `--components content`, which never uses `--replace`.
4. **Destructive replacement** needs `--replace`, `--confirm <exact backup id>` and `--preserve-to <new or empty dir>`. It is refused while anything is connected to the target database. Existing files are copied and verified first. The existing database is **renamed** `<db>_pre_restore_<ts>`, never dropped.
5. **Owner role** (Phase 4.6). The owner is resolved in this order: `--pg-owner <role>`, then `BACKUP_PG_RESTORE_OWNER`, then the owner recorded in the manifest. The tool refuses a role that does not exist or a superuser, including an explicitly requested `tenq_dba` (tested).
6. Every run writes a report and prints `RESTORE_RESULT=DRY_RUN_OK | RESTORED_AND_VERIFIED | FAILED`.
7. **Always run `--dry-run` first.**

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | OK |
| `2` | refused (nothing changed) |
| `1` | error (see the report) |
| `3` | verification failed |

## 2. Choose the scenario

| Situation | Procedure |
|---|---|
| Look at old data (a dispute, an accidental edit) | §3 isolated restore; inspect; **do not cut over** |
| Catalogue damaged, students and payments fine | §6 content-only |
| Live data or database damaged, server fine | §3 to prove the backup, then §4 |
| Server lost | §5 |
| Unsure | §3: it changes nothing in production |

**Pick the backup:**
1. `$T backup status`.
2. Choose the newest `COMPLETE` backup taken **before** the incident.
3. Protect it immediately: `$T backup protect --backup <id>`.

## 3. Isolated restore (safe; no production change)

```sh
ID=tenq-YYYYMMDDTHHMMSSZ-xxxxxx
DB=tenq_restore_$(date +%Y%m%d)          # the name must start with tenq_restore_ (pg_hba admits tenq_app to these)
VOL=tenq_restore_$(date +%Y%m%d)
$T -v $VOL:/restore backup verify  --backup $ID
$T -v $VOL:/restore backup restore --backup $ID --data-target /restore --pg-target-db $DB --dry-run
$T -v $VOL:/restore backup restore --backup $ID --data-target /restore --pg-target-db $DB
# or: tenq-operator --restore-volume $VOL backup restore --backup $ID --data-target /restore --pg-target-db $DB [--dry-run]
```

**Expect:**
- `RESTORE_RESULT=RESTORED_AND_VERIFIED`;
- report checks: verification OK, row counts OK, **10** migrations, SQLite `integrity_check ok`, JSON counts compared;
- the database owner is `tenq_app`.

**Tested in Phase 4.6:**
- 0 objects not owned by `tenq_app`;
- `RESTORED_FROM_BACKUP_<id>.json` present in the restored volume;
- `tenq_app` can open `tenq_restore_*` over TLS and no other database.

**Optional application check against the copy.** The container is not public and publishes no ports.

```sh
umask 077; sed "s#@postgres:5432/tenq\$#@postgres:5432/$DB#" deploy/env/app.env > /root/app-restore-check.env; umask 022
docker run -d --name tenq-restore-check --network tenq_db --read-only --tmpfs /tmp \
  --env-file /root/app-restore-check.env -e NODE_ENV=production -e DATA_STORE_DIR=/data \
  -e PGSSLROOTCERT=/run/tenq-tls/ca.crt -e PASSWORD_BLOCKLIST_FILE=/run/tenq-config/password-blocklist.json \
  -v $VOL:/data -v "$PWD/deploy/tls/ca.crt:/run/tenq-tls/ca.crt:ro" \
  -v /srv/tenq-config/password-blocklist.json:/run/tenq-config/password-blocklist.json:ro tenq-app:production
docker exec tenq-restore-check node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>r.text()).then(console.log)"
docker rm -f tenq-restore-check; shred -u /root/app-restore-check.env
```

This container holds production secrets. Never publish it and never use it for writes.

**Clean-up.** When the copy is no longer needed:
- run `$DC exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE <DB>"'`;
- run `docker volume rm $VOL`.

## 4. In-place replacement of production data (destructive; owner decision)

**Preconditions:**
- §3 succeeded for the same backup;
- the owner has approved;
- downtime is expected.

```sh
ID=tenq-YYYYMMDDTHHMMSSZ-xxxxxx
PRES=tenq_preserved_$(date +%Y%m%d%H%M)
$T backup backup --protect --label before-restore-$ID        # last copy of the current state, if possible
$DC stop app
$T -v tenq_app_data:/data-live -v $PRES:/preserve backup restore --backup $ID \
   --data-target /data-live --pg-target-db tenq --replace --preserve-to /preserve --confirm $ID --dry-run
$T -v tenq_app_data:/data-live -v $PRES:/preserve backup restore --backup $ID \
   --data-target /data-live --pg-target-db tenq --replace --preserve-to /preserve --confirm $ID
# or: tenq-operator --live-data --preserve-volume $PRES backup restore --backup $ID --data-target /data-live \
#        --pg-target-db tenq --replace --preserve-to /preserve --confirm $ID [--dry-run]
$DC start app && $DC ps          # wait for "healthy"
tenq-operator health             # HEALTHY; role tenq_app, owner tenq_app
```

**Tested in Phase 4.6:**
- `tenq` was recreated owned by `tenq_app`, with 0 foreign-owned objects and PUBLIC without `CONNECT`;
- the old data was preserved;
- the app restarted healthy;
- operator `health` reported HEALTHY.

**Then:**
- `https://10qchallenge.in/api/health/live` returns 200;
- spot-check a known login, an order and an enrolment;
- keep the renamed `tenq_pre_restore_…` database and `$PRES` until the owner confirms.

**Rollback of a failed replace:**
1. Rename the new `tenq` to `tenq_failed_<ts>`.
2. Rename `tenq_pre_restore_<ts>` back to `tenq`.
3. Copy the preserved files into an empty `tenq_app_data`.

**Payments after the backup point** are not in the restored database. Before reopening checkout:
- compare the PayU dashboard with the restored orders;
- re-settle only verified payments through the admin reconciliation.

**Never** mark a payment as paid without PayU's server-side verification.

**Sessions** after the backup point are lost. Users log in again; `JWT_SECRET` is unchanged.

## 5. New server (total loss)

1. Provision the server and harden it (runbook B-1 to B-5). Restore DNS only at the end.
2. Check out the release at the manifest's `application.version` commit, or later.
3. Restore from the owner's vault:
   - `deploy/env/*.env`;
   - `deploy/tls/*`, or re-issue it;
   - the backup key;
   - `/etc/tenq-backup/backup.conf`;
   - `/srv/tenq-config/password-blocklist.json`, or recreate it ([PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md)).
4. Copy the chosen backup from off-site into `/srv/tenq-backups/backups/<id>` (owner 1001), then run `$H init`.
5. Build the images. Run `$DC up --no-start`, then `$DC start postgres`. The initdb script creates `tenq_app` and an empty `tenq` owned by it. **Do not start the app.**
6. Run `$T backup verify --backup <id>`.
7. Restore with `--replace` as in §4, with `--preserve-to` a new volume. The empty initial database is renamed, not dropped.
8. Run `$DC up -d app caddy`, then the §4 checks, then DNS ([PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md)).
9. Install the cron files. Reconcile payments made after the backup point.

**Bootstrap after a server rebuild.** The restore closes first-time bootstrap. The restored Super Admin continues to work; a lost Super Admin goes through recovery.

## 6. Content-only restore

```sh
VOL=tenq_content_$(date +%Y%m%d)
$T -v $VOL:/restore backup restore --backup $ID --data-target /restore --components content --dry-run
$T -v $VOL:/restore backup restore --backup $ID --data-target /restore --components content
```

The tool never applies content to the live directory. With the app stopped, and a protected backup taken just before, copy only the damaged **whole files** into the live volume. Never delete or renumber content records referenced by orders.

## 7. Report

Each run writes `/srv/tenq-backups/reports/restore-<id>-<ms>.json`. It covers the steps, checks, targets, the owner role, the preserved database and the result, and contains no secrets. File it with the incident record.
