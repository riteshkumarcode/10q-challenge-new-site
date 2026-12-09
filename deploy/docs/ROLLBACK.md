# 10Q Challenge — Rollback Plan

**Supersedes** `deploy/10Q_PRODUCTION_ROLLBACK_PLAN.md` (Phase 4.5, git-ignored). This version adds:
- the PostgreSQL role split;
- the operator container;
- the pre-launch owner replacement, which closes the Phase 4.5 gap R-D5;
- the scheduler;
- the pre-launch access gate.

**Helpers:** `DC="docker compose -f /opt/tenq/app/deploy/docker-compose.production.yml --project-name tenq"`, `H="sh /opt/tenq/app/deploy/backup/tenq-backup-host.sh"`, and `tenq-operator` ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)).

## 1. Principles

1. **The owner decides every rollback.** The decision is recorded in `/root/tenq-deploy-log.md`.
2. **Preserve before you reverse.** Take a protected backup, plus a preserved copy in a **new** volume. Nothing is deleted.
3. **The database is forward-only.** There are no down-migrations. A code rollback only goes to an image with the same migration set (§4); otherwise restore (§5).
4. **Volumes are never removed after initialization.** `down -v`, `docker volume rm tenq_*` and `docker system prune --volumes` are forbidden. The only exception is R-D2, before launch, approved.
5. **PayU is the financial truth.** Reconcile before reopening checkout. Never mark a payment paid without PayU server-side verification.
6. **No secret in any output.** Never run `docker compose config` without `--quiet`: it prints every secret from the env files.

## 2. Triggers

| Trigger | Immediate action | Rollback |
|---|---|---|
| `app` unhealthy for more than 5 minutes, and a restart doesn't help | `$DC logs app --since 15m` | §4 if the cause is the release |
| Startup gate exit 78 after a configuration change | Read the variable **name** in the log | §6 |
| Payment callbacks failing / settlement mismatch | Owner sets `PAYU_ENV=sandbox` (§6) | R-E1, reconcile |
| Data corruption or loss | `$DC stop app` | §5 |
| Security incident | Stop the app, preserve the logs | §7 |
| Certificate or DNS failure | `$DC logs caddy` | R-H |
| Jobs failing (`tenq-jobs` alerts) | [SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) §5 | R-F4 |
| Disk more than 85 % full | Prune **images and build cache only** | — |

## 3. Assets prepared before every change

| Asset | How to produce it |
|---|---|
| Previous images | `docker tag tenq-app:production tenq-app:release-<sha>`, and the same for `tenq-operator:release` |
| Protected backup | `$H backup --protect --label before-<change>`, then `$H verify --backup <id>` |
| Configuration snapshots | `install -d -m 0700 /root/tenq-config-history`, then `install -m 0600 deploy/env/<f>.env /root/tenq-config-history/<f>.env.<ts>` |
| DNS snapshot | Every record of both domains, kept by the owner before DNS is changed |
| Git position | `git -C /opt/tenq/app rev-parse HEAD` |

## 4. Application (code) rollback

**Before public launch:** fix forward. That means a new commit, review, build, `$DC up -d --no-build app`.

**After launch, to the previous image:**
1. Check the migration sets. `tenq-operator migrations` lists the applied migrations. If the current release added one that the previous release does not know, **stop**: use §5, or fix forward. `migrate` and `health` refuse an older release against a newer database, because unknown migrations are reported.
2. Run:
   ```sh
   $H backup --protect --label before-app-rollback
   docker tag tenq-app:production tenq-app:failed-$(date +%Y%m%d%H%M)
   docker tag tenq-app:release-<prev> tenq-app:production
   git -C /opt/tenq/app checkout <prev tag>
   $DC up -d --no-build app && $DC ps
   tenq-operator health
   ```
3. Verify:
   - `/app/BUILD_APP_URL` is the canonical URL;
   - `/api/health/live` returns 200;
   - login works;
   - the migrations are unchanged.

## 5. Data rollback: restore (destructive; owner decision)

Follow [RESTORE_GUIDE.md](RESTORE_GUIDE.md):
1. §3: prove the backup in a new volume and database.
2. §4: replace in place.

**Effects:**
- objects are recreated owned by `tenq_app`;
- the old database is renamed, not dropped;
- the old files are preserved;
- `RESTORED_FROM_BACKUP_<id>.json` is written, which closes first-time bootstrap. The Super Admin is recovered, if needed, through [SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §5.

**After the restore:** reconcile PayU payments made after the backup point. Users who logged in after that point log in again.

## 6. Configuration rollback

1. Run `$DC stop app`.
2. Restore the snapshot: `install -m 0600 /root/tenq-config-history/app.env.<ts> /opt/tenq/app/deploy/env/app.env`.
3. Run `$DC up -d --no-build app`, then `tenq-operator health`.

**Special cases:**
- **PayU live → sandbox (R-E1):** set `PAYU_ENV=sandbox`, then `$DC up -d --no-build app`. Live checkout stops at once.
- **Public → pre-launch gate (R-G2):** set `TENQ_SITE_MODE=prelaunch` in `deploy/.env` (or remove the line), then run `$DC up -d --force-recreate caddy`. The site is behind Basic-Auth again, and the PayU return URL stays open.
- **Database password:** [DATABASE_ROLES.md](DATABASE_ROLES.md) §8.
- **Blocklist:** never edit it in place. Create a new file, verify it, then swap ([PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md)).

## 7. Security incident

1. Run `$DC stop app caddy`.
2. Run `$DC logs --no-color > /root/incident-<ts>/compose.log`, then `$H backup --protect --label incident-<ts>`.
3. Rotate the affected secrets on the VPS:
   - `JWT_SECRET` (logs everyone out), `CRON_SECRET`, `INTERNAL_REVALIDATION_SECRET`;
   - the PayU and e-mail keys, in their dashboards;
   - `tenq_app` ([DATABASE_ROLES.md](DATABASE_ROLES.md) §8);
   - `tenq_dba` with `ALTER ROLE` from `postgres.env`, the same way.
4. **Compromised admin:** follow [SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §5 (`credential-status COMPROMISED` → `admin-role-remove --recovery` → successor). Never delete rows.
5. Run `$DC up -d --no-build app caddy` after owner approval.

## 8. Rollback by deployment step ([DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md))

| ID | Situation | Action | Data impact |
|---|---|---|---|
| R-A | Preparation (A) | Fix the repository with a new commit; never rewrite pushed history | None |
| R-B | Infrastructure (B) | Fix in place, or rebuild the VPS from the plain template. Keep `ca.key`, the blocklist and the backup-key copy off-server first. | None |
| R-C | Images / PostgreSQL first start (C). The initdb script failed (missing or short `TENQ_APP_DB_PASSWORD`). | The container stops with `[tenq-initdb] …`. Before any data exists: `$DC down` (no `-v`), remove **only** `tenq_pg_data` after confirming it holds no `tenq` tables, fix `postgres.env`, then repeat C-2. | None |
| R-D1 | Init dry run refuses | Nothing changed. Fix the cause. | None |
| R-D2 | Confirmed init failed part-way | **Exception path, before launch, owner-approved:**<br>1. Preserve both volumes: `tar` to `/srv/tenq-backups/failed-init-<ts>/` and `$H backup --protect`.<br>2. `$DC down` (no `-v`).<br>3. Remove **only** `tenq_app_data` and `tenq_pg_data`, after verifying that no user account exists.<br>4. Repeat from C-2. | Initialization data only |
| R-D3 | Marker refused | Take or verify a new backup, then repeat. | None |
| R-D4 | Bootstrap e-mail never arrives | Keep the account (unusable hash, `RESET_REQUIRED`). Fix the e-mail configuration, then request the reset again. | None |
| R-D5 | Wrong person or mailbox used for the owner account | **Resolved in Phase 4.6:** `tenq-operator owner-replace` ([SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §4). Pre-launch only, before any activity (any sandbox order counts). The audit history is kept and exactly one Super Admin results. After activity: §5 recovery. | None (account rows kept) |
| R-E1 | Live PayU problem | §6 PayU → sandbox; reconcile; refund through PayU if the owner decides | Orders kept |
| R-E2 | E-mail failure | Fix the provider; no data rollback | None |
| R-F | Restore rehearsal fails | **No launch.** Keep the scratch targets, fix the tooling, repeat. | None |
| R-F4 | Jobs failing | `rm /etc/cron.d/tenq-jobs` (or `tenq-backup`) stops them. Investigate, then reinstall. | None |
| R-G | Acceptance failure | Fix forward. The acceptance records stay and are listed in the log. | Acceptance data |
| R-G2 | Public mode opened too early | §6 public → pre-launch | None |
| R-H | DNS or certificate failure | Restore the DNS snapshot (TTL 300 s) and keep the pre-launch gate. Caddy keeps the certificates it already has. Fix the cause (a wrong A record, port 80 blocked), then retry. | None |

## 9. Checklist after any rollback

- [ ] `$DC ps`: `app` and `postgres` healthy, `caddy` up, exactly one `app`.
- [ ] `tenq-operator health`: HEALTHY (role `tenq_app`, not a superuser, TLS, 0 pending).
- [ ] `/api/health/live` returns 200 externally; `/api/internal/*` and `/api/health/ready` return 404.
- [ ] The site mode (`prelaunch` / `public`) is as the owner decided.
- [ ] The owner can log in; there is one active Super Admin.
- [ ] `PAYU_ENV` is as decided; payments reconciled.
- [ ] A protected backup has been taken after the rollback and verified.
- [ ] `sh deploy/scheduler/tenq-jobs.sh check` exits 0.
- [ ] Preserved volumes and databases are listed with a removal decision date.
- [ ] The owner has signed the log entry.
