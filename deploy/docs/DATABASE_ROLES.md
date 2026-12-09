# 10Q Challenge — PostgreSQL Role Architecture (Phase 4.6)

This document resolves blocker **B-3** (superuser role conflict). It was tested on a fresh, disposable PostgreSQL 16 by `scripts/test-deploy-stack-phase4-6.js`.

## 1. Roles

| Role | Kind | Used by | Never used by |
|---|---|---|---|
| `tenq_dba` (`POSTGRES_USER`) | **Provisioning superuser**, created by the `postgres:16` image on the first start of an empty volume | Backup and restore tool; break-glass `psql` by the operator | The application; `tenq-prod-init`; any operator command except `backup` |
| `tenq_app` | **Application role**: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 40` | The application (`DATABASE_URL`); `tenq-prod-init`; operator `health` / `migrations` / `migrate`; Super Admin tools | — |

`tenq_app` **owns** database `tenq` and its `public` schema. That ownership is exactly what lets it do the following during initialization and migrations, and nothing more:
- create the `commerce`, `learning`, `content` and `identity` schemas;
- create every table, sequence and function in them.

It cannot:
- create databases or roles;
- bypass row security;
- replicate;
- read other databases.

## 2. How the roles are created (automatic, first start only)

[`deploy/postgres/initdb/10-tenq-app-role.sh`](../postgres/initdb/10-tenq-app-role.sh) is mounted at `/docker-entrypoint-initdb.d`. The image runs it **once**, as `tenq_dba`, when the data volume is empty. The script:

1. **Refuses**, failing the first start visibly, when:
   - `TENQ_APP_DB_PASSWORD` is missing or shorter than 32 characters;
   - the application role equals `POSTGRES_USER`;
   - `POSTGRES_DB` is `postgres`.
2. Creates `tenq_app` with the attributes above. psql reads the password from the environment (`\getenv`), so it is never on a command line or in a log.
3. Runs `ALTER DATABASE tenq OWNER TO tenq_app` and `REVOKE ALL ON DATABASE tenq FROM PUBLIC`.
4. Runs `REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC`.
5. Runs `ALTER SCHEMA public OWNER TO tenq_app` and `REVOKE ALL ON SCHEMA public FROM PUBLIC`.

**Configuration (`deploy/env/postgres.env`):**
- `POSTGRES_USER=tenq_dba`;
- `POSTGRES_PASSWORD=<GEN>`;
- `POSTGRES_DB=tenq`;
- `TENQ_APP_DB_PASSWORD=<GEN>`. This value **must equal** the password inside `DATABASE_URL` in `app.env`.

**If the volume already exists**, the script does not run. On an existing deployment, the operator applies the same SQL by hand as `tenq_dba` (§6).

## 3. Network access (`deploy/postgres/pg_hba.conf`)

| Type | Database | User | Method |
|---|---|---|---|
| `local` (inside the container) | all | all | scram-sha-256 |
| `hostssl` | `tenq` | `tenq_app` | scram-sha-256 |
| `hostssl` | all | `tenq_dba` | scram-sha-256 |
| `hostssl` | all | all | **reject** |
| `hostnossl` | all | all | **reject** |

**Verified:**
- `tenq_app` → `tenq` over TLS works;
- `tenq_app` → `postgres` is rejected;
- plain TCP is rejected;
- an unknown role is rejected;
- PostgreSQL publishes **no** host port. It sits on the internal network `tenq_db` only.

## 4. Who connects as what

| Component | Role | How |
|---|---|---|
| `app` container | `tenq_app` | `DATABASE_URL`, TLS verify-full (`PGSSLROOTCERT`) |
| Operator `init`, `health`, `migrations`, `migrate`, `owner-*`, `credential-status`, `admin-role-remove` | `tenq_app` | `app.env` (the same URL); verified TLS through the application's own TLS policy (`lib/db-tls.ts`) |
| Operator `backup …` and the compose `backup` service | `tenq_dba` | `postgres.env`, `PGSSLMODE=verify-full` |
| Break-glass `psql` | `tenq_dba` | `$DC exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -U "$POSTGRES_USER" -d tenq'` (local socket inside the container; the password comes from the container's own environment, never the command line) |

**Verified on the running stack:**
- every remote session on `tenq` belongs to `tenq_app`;
- every one of those sessions uses TLS.

## 5. Safety checks that stay in force

These checks were not weakened:
- `tenq-prod-init` refuses a superuser `DATABASE_URL`. **Tested:** `tenq_dba` is refused.
- It also refuses a role that does not own the database, and a database name that looks like dev, test or staging.
- Operator `migrate` refuses a superuser, a non-owner, and an unknown (newer) migration.
- Operator `health` reports UNHEALTHY for a superuser or a non-owner.

## 6. Backup and restore under the role split

**Backup.** The backup runs as `tenq_dba` with `pg_dump` of the whole database. The manifest records `databaseOwner` (`tenq_app`).

**Restore** (Phase 4.6 change in `scripts/backup/tenq-backup.js`):
1. `CREATE DATABASE … OWNER tenq_app`.
2. `REVOKE ALL ON DATABASE … FROM PUBLIC`.
3. `pg_restore --no-owner --no-privileges --role=tenq_app`.

So every schema, table, sequence and function is recreated **owned by `tenq_app`**. The owner is resolved in this order:
1. `--pg-owner`;
2. `BACKUP_PG_RESTORE_OWNER`;
3. the manifest.

The restore **refuses** a role that does not exist or that is a superuser.

**Verified:**
- a non-destructive restore into a new database: 0 objects not owned by `tenq_app`;
- a destructive replace of the live `tenq`: 0 objects not owned by `tenq_app`, PUBLIC has no `CONNECT`, and the application restarts healthy.

## 7. Applying the split to an existing volume (manual, `tenq_dba`)

Use this only for an existing volume where the initdb script never ran. Take a verified backup first.

```sh
DC="docker compose -f /opt/tenq/app/deploy/docker-compose.production.yml --project-name tenq"
# The password is read from postgres.env inside the container; it is never typed or echoed.
$DC exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres' <<'SQL'
\getenv app_pw TENQ_APP_DB_PASSWORD
CREATE ROLE tenq_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 40 PASSWORD :'app_pw';
ALTER DATABASE tenq OWNER TO tenq_app;
REVOKE ALL ON DATABASE tenq FROM PUBLIC;
SQL
```

For a database that already holds objects owned by another role, use a **restore** (§6) instead of `REASSIGN OWNED`. It rebuilds every object as `tenq_app` and is the tested path.

## 8. Password rotation (`tenq_app`) — maintenance window, application stopped

1. Take a verified backup ([BACKUP_GUIDE.md](BACKUP_GUIDE.md)).
2. Run `$DC stop app`.
3. Generate the new value on the VPS into **both** files, never echoing it:
   - `TENQ_APP_DB_PASSWORD` in `postgres.env`;
   - the password part of `DATABASE_URL` in `app.env`.
   Use the `setv` helper of the runbook (B-8).
4. Run `$DC up -d postgres`. This recreates the container so that it reads the new `postgres.env`; the data volume is unchanged.
5. Apply the new password with:
   ```sh
   $DC exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres' <<'SQL'
   \getenv app_pw TENQ_APP_DB_PASSWORD
   ALTER ROLE tenq_app PASSWORD :'app_pw';
   SQL
   ```
6. Run `$DC up -d app`, then operator `health` ([OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md)). Expect `HEALTHY`.
