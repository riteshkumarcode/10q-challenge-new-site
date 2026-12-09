# ==============================================================================
# 10Q CHALLENGE — backup / restore tool image (Phase 4.3)
#
# PostgreSQL 16 client tools (pg_dump / pg_restore / psql, same major version as the server) plus the
# Node.js 24 runtime (node:sqlite online backup API). Contains NO secrets, NO data and NO application
# code: only scripts/backup/tenq-backup.js. Built from the repository root:
#   docker build -f deploy/backup/Dockerfile -t tenq-backup:local .
# The build context is restricted by deploy/backup/Dockerfile.dockerignore (allow-list).
# ==============================================================================
# Phase 4.8: base images are overridable so release builds can pin them by immutable digest, e.g.
#   --build-arg NODE_IMAGE=node:24-bookworm-slim@sha256:... --build-arg PG_IMAGE=postgres:16@sha256:...
ARG NODE_IMAGE=node:24-bookworm-slim
ARG PG_IMAGE=postgres:16
FROM ${NODE_IMAGE} AS node

FROM ${PG_IMAGE}
# Node.js binary only (no npm); the tool has no third-party dependencies.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY scripts/backup/tenq-backup.js /opt/tenq-backup/tenq-backup.js
RUN node --version \
 && pg_dump --version \
 && groupadd --system --gid 1001 tenq \
 && useradd --system --uid 1001 --gid 1001 --home-dir /nonexistent --shell /usr/sbin/nologin tenq \
 && printf '#!/bin/sh\nexec /usr/local/bin/node /opt/tenq-backup/tenq-backup.js "$@"\n' > /usr/local/bin/tenq-backup \
 && chmod 0755 /usr/local/bin/tenq-backup \
 && chmod 0644 /opt/tenq-backup/tenq-backup.js \
 && install -d -o 1001 -g 1001 -m 0700 /backups /restore /preserve /content-restore
# /backups, /restore, /preserve and /content-restore are owned by the tool user so that a NEW, empty Docker volume
# mounted there inherits that ownership (restore targets are always new / empty volumes).
ENV DATA_STORE_DIR=/data \
    BACKUP_ROOT=/backups \
    NODE_ENV=production
# Same uid as the application container (owner of the /data volume); never root.
USER 1001:1001
ENTRYPOINT ["/usr/local/bin/tenq-backup"]
CMD ["status"]
