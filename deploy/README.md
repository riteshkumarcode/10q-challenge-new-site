# 10Q Challenge — Production deployment (`deploy/`)

This directory holds everything needed to run 10Q Challenge in production on the Hostinger VPS (KVM 4) with Docker Compose. Start here.

**Status:** the stack has been prepared and rehearsed only on disposable, synthetic environments. It has **not** been deployed to the VPS. No production database, DNS record, PayU account or administrator account has been created or changed.

---

## 1. Stack at a glance

| Service | Image | Role | Networks |
|---|---|---|---|
| `caddy` | `caddy:2` | Publicly trusted HTTPS, HSTS, security headers, pre-launch gate, blocks `/api/internal/*` | `edge` |
| `app` | `tenq-app:production` (built on the VPS; also tagged `release-<commit>` for rollback) | Next.js 16 standalone on Node 24 (single instance). Connects as the non-superuser `tenq_app` | `edge`, `db` |
| `postgres` | `postgres:16` | Primary database. TLS only, no published port | `db` (internal) |
| `backup` | `tenq-backup:local` | Encrypted backup / verify / restore (profile `backup`). Connects as `tenq_dba` | `db` |
| operator | `tenq-operator:release` | One-shot administration container: initialization, migrations, Super Admin bootstrap. No Docker socket, no ports | `db` |

Compose file: [docker-compose.production.yml](docker-compose.production.yml) · project name `tenq` · volumes `tenq_app_data`, `tenq_pg_data`, `tenq_caddy_data`, `tenq_caddy_config`.

## 2. Documentation index (authoritative, tracked)

Read in this order for a first deployment.

| # | Document | Covers |
|---|---|---|
| 1 | [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md) | End-to-end procedure, sections A–I, with gates |
| 2 | [docs/ENVIRONMENT_INVENTORY.md](docs/ENVIRONMENT_INVENTORY.md) | Every environment variable, which file holds it, who may see it |
| 3 | [docs/DATABASE_ROLES.md](docs/DATABASE_ROLES.md) | `tenq_dba` / `tenq_app` split, `pg_hba`, break-glass access, password rotation |
| 4 | [docs/INITIALIZATION.md](docs/INITIALIZATION.md) | One-time production initialization (dry run, confirmation token, refusals) |
| 5 | [docs/OPERATOR_CONTAINER.md](docs/OPERATOR_CONTAINER.md) | The operator container and its commands |
| 6 | [docs/SUPER_ADMIN_BOOTSTRAP.md](docs/SUPER_ADMIN_BOOTSTRAP.md) | First Super Admin, pre-launch replacement, post-launch recovery |
| 7 | [docs/BOOTSTRAP_MARKER.md](docs/BOOTSTRAP_MARKER.md) | Bootstrap marker and closure files |
| 8 | [docs/PASSWORD_BLOCKLIST.md](docs/PASSWORD_BLOCKLIST.md) | The password blocklist file and how it is mounted |
| 9 | [docs/PRELAUNCH_HTTPS_PAYU.md](docs/PRELAUNCH_HTTPS_PAYU.md) | DNS → trusted HTTPS → gated app → PayU callback → live payment → launch |
| 10 | [docs/SCHEDULED_JOBS.md](docs/SCHEDULED_JOBS.md) | Host cron jobs, locking, retries, monitoring |
| 11 | [docs/BACKUP_GUIDE.md](docs/BACKUP_GUIDE.md) | Encrypted backups, verification, off-site copy |
| 12 | [docs/RESTORE_GUIDE.md](docs/RESTORE_GUIDE.md) | Isolated and destructive restore |
| 13 | [docs/ROLLBACK.md](docs/ROLLBACK.md) | Rollback decisions per stage |

## 3. Directory layout

| Path | Contents | In Git |
|---|---|---|
| `docker-compose.production.yml`, `Caddyfile` | Production stack and reverse proxy | yes |
| `caddy/gate-prelaunch.caddy`, `caddy/gate-public.caddy` | Site gate selected by `TENQ_SITE_MODE` (default `prelaunch`) | yes |
| `env/*.env.example` | Templates only. Real `env/*.env` files are created on the VPS and are git-ignored | templates only |
| `postgres/pg_hba.conf`, `postgres/initdb/` | Client authentication and the `tenq_app` role creation script | yes |
| `tls/` | Internal PostgreSQL TLS material, generated on the VPS by `scripts/generate-pg-tls.sh` | **no** (ignored) |
| `operator/`, `backup/`, `scheduler/` | Operator image, backup image and host wrappers, cron definitions | yes |
| `rehearsal/` | Local rehearsal overrides. Never used on the VPS | yes |
| `release/RELEASE_MANIFEST.md` | Release file inventory for this release | yes |
| `data-audit/` | Phase 4.3–4.4 data and owner-decision audits (git-ignored by the `10Q_*.md` rule) | **no** |
| `10Q_*.md` | Phase reports (git-ignored by the `10Q_*.md` rule; evidence, not instructions) | **no** |

## 4. Superseded documents — do not follow

| Document | Status | Replaced by |
|---|---|---|
| `HOSTINGER_DEPLOYMENT_GUIDE.md` (repository root) | Superseded: hPanel / PM2 / Nginx / root `docker-compose.yml` methods | this README and `docs/DEPLOYMENT_RUNBOOK.md` |
| `README.md` §3B and §4 (repository root) | Superseded: root `docker-compose.yml` (removed) and SQL Server setup | `docs/DEPLOYMENT_RUNBOOK.md`, `docs/INITIALIZATION.md` |
| `ecosystem.config.js` (PM2) | Not used in production | `docker-compose.production.yml` |
| `deploy/10Q_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (git-ignored, Phase 4.5) | Superseded | `docs/DEPLOYMENT_RUNBOOK.md` |
| `deploy/10Q_PRODUCTION_ENVIRONMENT_INVENTORY.md` (git-ignored, Phase 4.5) | Superseded | `docs/ENVIRONMENT_INVENTORY.md` |
| `deploy/10Q_PRODUCTION_ROLLBACK_PLAN.md` (git-ignored, Phase 4.5) | Superseded | `docs/ROLLBACK.md` |
| `deploy/data-audit/10Q_SUPER_ADMIN_BOOTSTRAP_DESIGN.md`, `10Q_PRODUCTION_INITIALIZATION_PLAN.md` (git-ignored) | Design history | `docs/SUPER_ADMIN_BOOTSTRAP.md`, `docs/INITIALIZATION.md` |

Where an older document disagrees with `deploy/docs/`, `deploy/docs/` wins.

## 5. Non-negotiable rules

- One `app` instance only. Never scale `app` and never run PM2 cluster mode.
- The application and initialization never connect as a PostgreSQL superuser.
- PostgreSQL publishes no port. Caddy publishes only 80 and 443.
- The site stays in `TENQ_SITE_MODE=prelaunch` until public launch is separately authorized ([docs/PRELAUNCH_HTTPS_PAYU.md](docs/PRELAUNCH_HTTPS_PAYU.md)).
- PayU is tested only against the publicly trusted production hostname. Never use an internal certificate or a hosts-file override.
- Never paste the output of `docker compose config` without `--quiet`: it prints every secret from the env files.
- No real credentials in Git. Secrets live only in `deploy/env/*.env` on the VPS (mode 0600).

## 6. Quick start (summary only — follow the runbook)

1. Prepare and verify the release images off the VPS (runbook A).
2. Harden the VPS, install Docker, copy `deploy/`, create `env/*.env` from the templates and generate TLS (runbook B).
3. Start `postgres` only; confirm roles and `pg_hba` (runbook C).
4. Initialize through the operator with dry run, then confirmation token; start `app` (runbook D).
5. DNS, trusted HTTPS and the pre-launch gate (runbook E, [docs/PRELAUNCH_HTTPS_PAYU.md](docs/PRELAUNCH_HTTPS_PAYU.md)).
6. Super Admin bootstrap with the owner present (runbook F).
7. Integrations, backups, scheduler and production acceptance (runbook G, H).
8. Public launch, only after separate written authorization (runbook I).
