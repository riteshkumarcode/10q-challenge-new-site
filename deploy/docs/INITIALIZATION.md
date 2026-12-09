# 10Q Challenge — Production Initialization

**Tool:** `scripts/prod-init/tenq-prod-init.js`, run as `tenq-operator init …` ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)).

**Supersedes** the git-ignored `10Q_PRODUCTION_INITIALIZATION_PLAN.md` for operations.

**Rehearsed** end to end on a disposable stack by `scripts/test-deploy-stack-phase4-6.js`, with the Phase 4.6 role architecture.

## 1. What it does

It creates the **empty** production stores exactly as the application would, but explicitly, audited, in a fixed order, and only on empty targets.

| Phase | Creates |
|---|---|
| `preflight` | Checks only (below) |
| `auth` | The login database `/data/database/10q_auth_dev.db`, from the application's schema, plus `lms_01` (`publicId`) |
| `commerce` | Schemas `commerce` and `learning` through the application's migration registry `01` … `10_student_uuid`. Then the three **seed test coupons** (`BITSAT500`, `EARLYBIRD`, `RANKER10`) are removed, and **only** when every column equals the seed. |
| `content-schema` | Schema `content` (CMS / blogs) |
| `content-store` | The 10 approved JSON stores, copied from the frozen, SHA-256-verified content export |
| `verify` | Re-checks everything |
| `marker` | `INITIALIZATION_COMPLETED.json`, written only against a **completed, verified backup** |
| `all` | `preflight` → `verify`, but not `marker` |

## 2. Safety checks (never weakened)

**Without `--confirm`:** every check runs, the plan is printed, and **nothing is written**. Tested: `/data` stays empty.

**`--confirm` additionally needs:**
- `TENQ_INIT_CONFIRM=INIT-tenq-<YYYYMMDD UTC>`, typed by the operator (tested: refused without it);
- `--owner-approval`.

There is **no `--force`**.

**It refuses, exiting 2 and changing nothing, when:**
- `NODE_ENV` is not `production`;
- the data directory is not absolute or does not equal `DATA_STORE_DIR`;
- the target is inside the repository or a build, backup, evidence or acceptance directory;
- `DATABASE_URL` is not PostgreSQL;
- the database name or owner differs from `--expect-db-name tenq` / `--expect-db-owner tenq_app`;
- **the connected role is a superuser** (tested: `tenq_dba` refused);
- the database name looks like dev, test or staging;
- a staging identity is present;
- any target already exists or is non-empty: an auth DB file, `-wal`/`-shm`, any table in `commerce`/`learning`/`content`/`identity`, migration rows, or the completion marker;
- the content export does not match the owner-approved manifest;
- the password blocklist is missing or invalid, or lacks the retired digests.

**Audit.** One JSON line per confirmed step goes to `/data/audit/initialization.log.jsonl` (0600). It records the release commit and never a secret.

## 3. Prerequisites

1. PostgreSQL has started with the role architecture ([DATABASE_ROLES.md](DATABASE_ROLES.md)): `tenq_app` owns `tenq`.
2. The `app` container is **created but never started**: `$DC up --no-start`, then `$DC start postgres`.
3. The data volume is owned by uid 1001 and empty (runbook C-2).
4. The blocklist exists ([PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md)).
5. The approved content export and its `manifest.json` are in `/srv/tenq-content-approved` (runbook A-6, B-4). They are mounted read-only at `/content`.
6. The backup tooling is set up ([BACKUP_GUIDE.md](BACKUP_GUIDE.md) §3).
7. The owner is present, with the approval reference.

## 4. Procedure (runbook D-1 to D-5)

```sh
OPERATOR="<operator name>"; APPROVAL="<decision-register ref>"; BACKUP_ID=""
pinit() { tenq-operator init "$@" --data-dir /data --operator "$OPERATOR" --owner-approval "$APPROVAL" --expect-db-name tenq --expect-db-owner tenq_app; }
CONTENT="--content-source /content/<export dir> --content-manifest /content/manifest.json"   # [--documents-source /content/<pdf dir>]
pinit all $CONTENT                                                     # D-1 dry run: every check PASS, exit 0
export TENQ_INIT_CONFIRM=INIT-tenq-$(date -u +%Y%m%d)                  # D-2: typed by the operator
pinit all $CONTENT --confirm
unset TENQ_INIT_CONFIRM
tenq-operator health                                                   # D-3
sh /opt/tenq/app/deploy/backup/tenq-backup-host.sh backup --protect --label post-initialization   # D-4; then: BACKUP_ID=<the printed id>
sh /opt/tenq/app/deploy/backup/tenq-backup-host.sh verify --backup "$BACKUP_ID"
pinit marker --backup-dir "/backups/backups/$BACKUP_ID"                # D-5 dry run
export TENQ_INIT_CONFIRM=INIT-tenq-$(date -u +%Y%m%d)
pinit marker --backup-dir "/backups/backups/$BACKUP_ID" --confirm
unset TENQ_INIT_CONFIRM
pinit preflight                                                        # expect REFUSED: already initialized
```



**Expected results:**

| Check | Expected |
|---|---|
| Commerce phase | Reports exactly 3 seed coupons removed |
| Migrations | 10 |
| Coupons | 0 |
| Orders | 0 |
| Ownership | Every schema and object owned by `tenq_app` (tested: 0 foreign-owned) |
| `health` | `HEALTHY`, `publicIdColumn: true` |
| First backup | Bootstrap state `absent`, which is correct before bootstrap |

**Stop if:** there is any refusal, error or partial phase. Read the reason. Never retry blindly ([ROLLBACK.md](ROLLBACK.md) R-D).

## 5. After initialization

Only now:
1. Run `$DC up -d app` (runbook D-6). Expect healthy, connected as `tenq_app` over TLS, and no new migration applied.
2. Go on to the Super Admin bootstrap ([SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md)).

**Later releases** use `tenq-operator migrate`, never `init` ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)).
