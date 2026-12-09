# 10Q Challenge — Scheduled Jobs (Phase 4.6)

This document resolves blocker **B-7** (cron not scheduled).

**Files:**
- [`deploy/scheduler/tenq-jobs.sh`](../scheduler/tenq-jobs.sh) (runner);
- [`deploy/scheduler/tenq-jobs.cron`](../scheduler/tenq-jobs.cron) (schedule).

**Tests:** `scripts/test-deploy-stack-phase4-6.js` ran the real jobs against the running application. It also ran the lock, retry and alert semantics with `flock` in a Linux container.

## 1. Which jobs are mandatory: inspected implementation

Each job was scheduled only after its implementation was read.

| Job | Route (POST, `CRON_SECRET` Bearer) | Implementation | Why it is safe to repeat | Schedule |
|---|---|---|---|---|
| **Order expiry** | `/api/internal/cron/expire-orders` | `commerce.expire_pending_orders()` | Locks candidates with `FOR UPDATE SKIP LOCKED`. Only rows in `PENDING_PAYMENT` past their TTL are touched. Reserved coupon redemptions are released. **It never settles, refunds or touches a paid order.** A second run finds nothing (tested: `expired: 0`). | every 10 min |
| **Transactional e-mail** (payment confirmation, enrolment, refund, doubt reply) | `/api/internal/cron/dispatch-notifications` | `dispatchPendingNotifications()` | Outbox rows carry a `dedupeKey` (one e-mail per event). Each row is claimed with a 60 s lease under a cross-process file lock. Up to 5 attempts with backoff, 7-day TTL, then `FAILED_PERMANENT`. Resend receives an `Idempotency-Key` (provider-side de-duplication); SendGrid has no equivalent, so the lease and dedupe key are the guard. | every 5 min |
| **Scheduled publishing** + cache revalidation | `/api/internal/cron/publish-scheduled?revalidate=true` | `SchedulerService.executeSchedulerCycle()`, then the revalidation outbox | Each article is claimed with a lease and claim token (`SKIP LOCKED`). Expired leases are recovered. Revalidation entries are idempotent. **It returns HTTP 200 even when some items failed**: the runner treats `failed > 0` or `errors > 0` as a failure, and retries and alerts. | every 5 min |
| Health / staleness | (runner `check`) | Heartbeat files | Read-only | every 15 min |

**Not scheduled (by design):**
- **Payment settlement.** It happens only in the hash-verified PayU return (`/api/payment/payu-callback`), with server-to-server verification, plus the admin reconciliation. No job can settle, so a job cannot cause a duplicate settlement.
- **Password-reset and e-mail-verification messages.** They are sent synchronously in the request and are never queued.
- **`/api/internal/cache/revalidate-outbox`.** It is covered by `publish-scheduled?revalidate=true`, which uses the same outbox. The separate HMAC route stays available for manual use.
- **Backups.** They have their own schedule: [BACKUP_GUIDE.md](BACKUP_GUIDE.md), `deploy/backup/cron.example`.

## 2. How the runner works

**Inside the single application container.** The runner calls `docker compose exec -T app node -e …` and fetches `http://127.0.0.1:3000/…`.
- `CRON_SECRET` is read from the container's own environment.
- It never appears in cron, on a command line, in a log or on the network.
- Caddy answers `404` for `/api/internal/*` from outside.

**Duplicate-run protection:**
1. **Host lock per job.** It uses `flock -n` on `/run/lock/tenq-job-<job>.lock`. An overlapping run of the **same** job is skipped and logged as `skipped: previous run still active`, with exit 0. Different jobs run independently (tested). Fallback: a `mkdir` lock, reclaimed after 15 minutes.
2. **The application's own guarantees** (§1): row locks, leases, claim tokens and dedupe keys.

**Single application instance.** The compose file sets `deploy.replicas: 1` for `app`. The startup gate refuses a `NODE_APP_INSTANCE` other than `0`. **Never scale the `app` service, and never run PM2 cluster mode.**

**Retries:**
- Transient failures (connection error, timeout, HTTP 5xx, partial failure) are retried after 10 s and 30 s, three attempts in total.
- HTTP 401 or a misconfiguration is **not** retried: exit 3 and an alert (tested).
- Recovery on the third attempt is tested.
- After a permanent outage: exit 1 and an alert after 3 attempts (tested).

**Logging and monitoring:**
- Every run appends one line to `/var/log/tenq-jobs.log`: job, attempt, and a summary (`http`, `success`, counts). It never contains a secret or a personal record.
- Alerts go to syslog: `logger -t tenq-jobs -p user.err`, visible with `journalctl -t tenq-jobs -p err`.
- A run that leaves notifications in `FAILED_PERMANENT` raises an alert even though it succeeded (tested).
- **Heartbeat.** `/var/lib/tenq-jobs/<job>.ok` holds the time of the last success. `tenq-jobs.sh check` (cron, every 15 min) alerts and exits 4 when a job has never succeeded or is older than its limit: expiry 60 min, the others 30 min (tested).

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | ok, or skipped (already running) |
| `1` | failed after retries |
| `3` | not retryable |
| `4` | stale (`check`) |

## 3. Installation (runbook F-4, after the application is initialized and healthy)

```sh
install -m 0644 -o root -g root /opt/tenq/app/deploy/scheduler/tenq-jobs.cron /etc/cron.d/tenq-jobs
install -d -m 0755 /var/lib/tenq-jobs
for j in expire-orders dispatch-notifications publish-scheduled; do sh /opt/tenq/app/deploy/scheduler/tenq-jobs.sh "$j"; echo "$j rc=$?"; done
sh /opt/tenq/app/deploy/scheduler/tenq-jobs.sh check; echo "check rc=$?"
tail -5 /var/log/tenq-jobs.log
```

**Expected:**
- each job reports `rc=0`;
- `check rc=0`;
- log lines such as `expire-orders ok attempt=1 {"http":200,"success":true,"expired":0}`.

The cron file calls the script through `/bin/sh`, so the executable bit is not required.

## 4. Alert routing (owner decision, external dependency)

Syslog alerts must reach a person. Choose one:
- a log-forwarding agent;
- a mail relay with a `journalctl -t tenq-jobs -p err --since -15min` watcher;
- the hosting provider's monitoring.

In addition, the external uptime monitor watches `https://10qchallenge.in/api/health/live`. Until alert routing is in place, the operator checks `journalctl -t tenq-jobs -t tenq-backup -p err` twice a day during hypercare.

## 5. Manual run / troubleshooting

- **Run a job now:** `sh /opt/tenq/app/deploy/scheduler/tenq-jobs.sh <job>`. It is safe at any time, including while cron runs it, because the overlap is skipped.
- **401 / exit 3:** `CRON_SECRET` in `app.env` changed without recreating the app. Run `$DC up -d app`.
- **Repeated exit 1:** check `$DC ps` and `$DC logs --since 30m app`, then operator `health`.
- **`FAILED_PERMANENT` notifications:** check the e-mail provider dashboard and the `EMAIL_*` values. Rows are kept for audit and are not re-sent automatically.
