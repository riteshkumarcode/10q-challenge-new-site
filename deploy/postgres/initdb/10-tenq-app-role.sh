#!/bin/sh
# ==============================================================================
# 10Q CHALLENGE — PostgreSQL role architecture (Phase 4.6). Runs ONCE, on the very first start of an
# EMPTY data volume (docker-entrypoint-initdb.d), as the provisioning superuser.
#
#   POSTGRES_USER (e.g. tenq_dba)  provisioning / backup / restore role. SUPERUSER (created by the
#                                   image). Never used by the application or by tenq-prod-init.
#   tenq_app                        application role: LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE,
#                                   NOREPLICATION, NOBYPASSRLS. OWNS database "tenq" (POSTGRES_DB) and
#                                   its public schema, so it can create the commerce / learning /
#                                   content schemas during initialization and nothing else.
#
# The application password comes from TENQ_APP_DB_PASSWORD (deploy/env/postgres.env); it must equal
# the password inside DATABASE_URL (deploy/env/app.env). psql reads it from the environment itself
# (\getenv, psql 15+): never on a command line, never logged (log_statement stays "none").
# Fails (and so fails the container's first start, visibly) when anything is missing or unsafe.
# ==============================================================================
set -eu

APP_ROLE="${TENQ_APP_DB_ROLE:-tenq_app}"
: "${POSTGRES_USER:?}"; : "${POSTGRES_DB:?}"
[ -n "${TENQ_APP_DB_PASSWORD:-}" ] || { echo "[tenq-initdb] TENQ_APP_DB_PASSWORD is not set (deploy/env/postgres.env)" >&2; exit 1; }
[ "${#TENQ_APP_DB_PASSWORD}" -ge 32 ] || { echo "[tenq-initdb] TENQ_APP_DB_PASSWORD is shorter than 32 characters" >&2; exit 1; }
[ "$APP_ROLE" != "$POSTGRES_USER" ] || { echo "[tenq-initdb] the application role must differ from POSTGRES_USER (the provisioning superuser)" >&2; exit 1; }
[ "$POSTGRES_DB" != "postgres" ] || { echo "[tenq-initdb] POSTGRES_DB must be the application database (tenq), not postgres" >&2; exit 1; }
case "$APP_ROLE" in *[!a-z0-9_]*|'') echo "[tenq-initdb] invalid TENQ_APP_DB_ROLE" >&2; exit 1;; esac

psql -X -v ON_ERROR_STOP=1 -q --username "$POSTGRES_USER" --dbname postgres \
     -v app_role="$APP_ROLE" -v app_db="$POSTGRES_DB" <<'SQL'
\getenv app_pw TENQ_APP_DB_PASSWORD
CREATE ROLE :"app_role" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  CONNECTION LIMIT 40 PASSWORD :'app_pw';
ALTER DATABASE :"app_db" OWNER TO :"app_role";
-- Only the application role may connect to the application database; nobody else by default.
REVOKE ALL ON DATABASE :"app_db" FROM PUBLIC;
-- The application role has no business in the maintenance databases.
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL

psql -X -v ON_ERROR_STOP=1 -q --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v app_role="$APP_ROLE" <<'SQL'
-- PostgreSQL 15+: public is owned by pg_database_owner (now the application role); make it explicit
-- and keep other roles out.
ALTER SCHEMA public OWNER TO :"app_role";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL

echo "[tenq-initdb] application role created (non-superuser) and set as owner of database $POSTGRES_DB"
