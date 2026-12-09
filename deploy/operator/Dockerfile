# syntax=docker/dockerfile:1
# ==============================================================================
# 10Q CHALLENGE — one-off OPERATOR image (Phase 4.6). The VPS has no Node.js: every operator task
# runs in this container, started by deploy/operator/tenq-operator-host.sh.
#
#   Base      : node:24-bookworm-slim (the approved application runtime) + PostgreSQL 16 client tools
#               (pg_dump / pg_restore / psql, same major version as the server; from apt.postgresql.org)
#   Contents  : the release's operator scripts, the application's lib/ (single source of truth for
#               schemas, migrations and TLS policy), migrations/ (no drafts), frontend node_modules.
#   NO secrets, NO data, NO Docker socket. Configuration arrives at run time (env file + mounts).
#   Runs as uid 1001 (owner of the /data volume), read-only root filesystem (wrapper flags).
#
# Build from the repository root (allow-list context: deploy/operator/Dockerfile.dockerignore):
#   docker build -f deploy/operator/Dockerfile --build-arg RELEASE_COMMIT=$(git rev-parse HEAD) -t tenq-operator:<tag> .
# ==============================================================================
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /opt/tenq/frontend
COPY frontend/package.json frontend/package-lock.json ./
# Same lockfile as the application image. Dev dependencies are included because the operator loads the
# application's TypeScript modules with jiti (no build step); install scripts are not run.
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund \
 && test -d node_modules/jiti && test -d node_modules/pg

FROM ${NODE_IMAGE}
ARG RELEASE_COMMIT=unknown
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    JITI_FS_CACHE=false \
    DATA_STORE_DIR=/data \
    BACKUP_ROOT=/backups \
    HOME=/tmp
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && install -d -m 0755 /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && apt-get purge -y curl gnupg && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* \
 && pg_dump --version | grep -q ' 16\.' \
 && groupadd --system --gid 1001 tenq \
 && useradd --system --uid 1001 --gid 1001 --home-dir /nonexistent --shell /usr/sbin/nologin tenq \
 && install -d -o 1001 -g 1001 -m 0700 /data /data-live /backups /restore /preserve /content-restore /scratch
WORKDIR /opt/tenq
COPY --from=deps /opt/tenq/frontend/node_modules ./frontend/node_modules
COPY frontend/package.json frontend/tsconfig.json ./frontend/
COPY frontend/lib ./frontend/lib
COPY frontend/types ./frontend/types
COPY migrations ./migrations
COPY scripts ./scripts
COPY deploy/operator/tenq-operator.js ./tenq-operator.js
RUN echo "${RELEASE_COMMIT}" > /opt/tenq/RELEASE_COMMIT \
 && test ! -e /opt/tenq/migrations/drafts \
 && test -f /opt/tenq/scripts/prod-init/tenq-prod-init.js \
 && test -f /opt/tenq/scripts/backup/tenq-backup.js \
 && chmod -R go-w /opt/tenq \
 && node -e "require('node:sqlite'); console.log('node', process.version, 'node:sqlite OK')"
USER 1001:1001
ENTRYPOINT ["node", "/opt/tenq/tenq-operator.js"]
CMD ["help"]
