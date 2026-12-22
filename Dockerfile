# syntax=docker/dockerfile:1
# ==============================================================================
# 10Q CHALLENGE — production application image (Phase 4.2)
#
#   Runtime : Node.js 24 LTS (built-in node:sqlite is required; Node 20 does not have it)
#   Output  : Next.js standalone server, ONE process (no PM2, no cluster)
#   Context : repository ROOT (docker build -f Dockerfile .)
#
# The public application URL is compiled into the build (NEXT_PUBLIC_* values are inlined by Next.js),
# so it is a deliberate BUILD ARGUMENT. The default is the canonical production domain. A local
# rehearsal image must be built with --build-arg NEXT_PUBLIC_APP_URL=http://127.0.0.1:<port>.
#
# The image contains NO secrets, NO databases and NO runtime data: everything mutable lives in the
# DATA_STORE_DIR volume (/data) and in PostgreSQL. Configuration is supplied at runtime (env file).
# ==============================================================================

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------- 1. dependencies ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/package-lock.json ./frontend/
# Root postinstall (cd frontend && npm install) is skipped; the frontend is installed reproducibly below.
RUN npm ci --ignore-scripts --no-audit --no-fund \
 && cd frontend && npm ci --include=dev --no-audit --no-fund

# ---------- 2. build ----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS builder
WORKDIR /src
ARG NEXT_PUBLIC_APP_URL=https://10qchallenge.tech
ARG NEXT_PUBLIC_SITE_URL=https://10qchallenge.tech
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
COPY --from=deps /src/node_modules ./node_modules
COPY --from=deps /src/frontend/node_modules ./frontend/node_modules
COPY . .
# next build --webpack, then sync-build.js (strips data/databases, packages migrations into standalone/).
RUN cd frontend && npm run build \
 && test -f /src/standalone/server.js \
 && test -f /src/standalone/.next/server/app/api/payment/payu-callback/route.js \
 && ! grep -rq 'localhost:3000' /src/standalone/.next/server/app/api/payment /src/standalone/.next/server/app/api/checkout \
 && test -n "${NEXT_PUBLIC_APP_URL}" && R=/src/standalone/.next/server/app/api/checkout/create-order/route.js && CH=$(grep -o 'X(0,\[[0-9,]*\]' "$R" | head -1 | tr -cd '0-9,' | tr ',' ' ') && grep -Fqs "${NEXT_PUBLIC_APP_URL}" "$R" $(for i in $CH; do echo /src/standalone/.next/server/chunks/$i.js; done) \
 && test -f /src/standalone/migrations/commerce/07_order_lifecycle.sql \
 && test -f /src/standalone/migrations/commerce/09_owner_test_enrollment.sql \
 && test -f /src/standalone/migrations/content/01_blog_cms_schema.sql \
 && test -f /src/standalone/migrations/learning/02_doubts_and_notes_schema.sql \
 && test -f /src/standalone/migrations/learning/03_topic_progress_context.sql \
 && test ! -e /src/standalone/migrations/drafts \
 && node -e "require('/src/standalone/node_modules/pg')" \
 && echo "${NEXT_PUBLIC_APP_URL}" > /src/standalone/BUILD_APP_URL
# Modes and ownership are prepared HERE, not in the runtime stage: a `chmod -R` / `chown -R` after COPY
# rewrites every file into a second image layer (about 550 MB per image). Application code: not group/other
# writable. The Next.js incremental cache (.next) is copied on its own so it can be owned by the runtime user.
RUN chmod -R go-w /src/standalone \
 && mv /src/standalone/.next /src/standalone-next

# ---------- 3. runtime --------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATA_STORE_DIR=/data
WORKDIR /app
RUN groupadd --system --gid 1001 app \
 && useradd --system --uid 1001 --gid app --home-dir /app --shell /usr/sbin/nologin app \
 && mkdir -p /data && chown app:app /data && chmod 0750 /data
# Application code is owned by root and not writable by the runtime user. Writable: /data (volume) and
# the Next.js incremental cache (.next: ISR / revalidatePath output) only. Modes were set in the builder.
COPY --from=builder --chown=root:root /src/standalone /app
COPY --from=builder --chown=app:app /src/standalone-next /app/.next
RUN node -e "require('node:sqlite'); console.log('node', process.version, 'node:sqlite OK')"
USER app
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# /app/server.js is the Next.js standalone server (cwd /app; migrations are read from /app/migrations).
CMD ["node", "/app/server.js"]
