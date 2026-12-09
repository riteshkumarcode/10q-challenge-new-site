#!/usr/bin/env sh
# ==============================================================================
# 10Q CHALLENGE — production job runner (Phase 4.6). Called by cron (deploy/scheduler/tenq-jobs.cron).
#
#   tenq-jobs.sh expire-orders            POST /api/internal/cron/expire-orders
#   tenq-jobs.sh dispatch-notifications   POST /api/internal/cron/dispatch-notifications
#   tenq-jobs.sh publish-scheduled        POST /api/internal/cron/publish-scheduled?revalidate=true
#   tenq-jobs.sh check                    exit 4 when a job has not succeeded recently (monitoring)
#
# Design (deploy/docs/SCHEDULED_JOBS.md):
#   * The request is made INSIDE the single application container (docker compose exec app node -e …),
#     to 127.0.0.1:3000. CRON_SECRET is read from the container's own environment: it never appears
#     on a command line, in cron, in a log or on the network outside the container.
#   * Duplicate-run protection, two layers: (1) one host lock per job (flock; mkdir lock as fallback),
#     so overlapping cron runs of the same job are skipped; (2) the application's own guarantees:
#     orders expire with SELECT … FOR UPDATE SKIP LOCKED on PENDING_PAYMENT only; notifications are
#     claimed with a 60 s lease under a cross-process file lock and deduplicated by dedupeKey, and sent
#     with the provider Idempotency-Key (Resend); scheduled articles are claimed with a lease token.
#   * Every job is idempotent: re-running it does nothing that has already been done. No job settles
#     a payment (settlement happens only in the verified PayU callback / reconciliation paths).
#   * Retries: transient failures (connection error, HTTP 5xx) are retried 3 times (10 s, 30 s);
#     401 / misconfiguration is NOT retried (exit 3). Failures go to syslog (logger -t tenq-jobs).
#   * Heartbeat: $TENQ_JOBS_STATE/<job>.ok holds the time of the last success; "check" alerts on staleness.
# Exit: 0 ok / skipped (already running), 1 failed after retries, 3 not retryable, 4 stale (check).
# ==============================================================================
set -u
TENQ_REPO_DIR="${TENQ_REPO_DIR:-/opt/tenq/app}"
TENQ_PROJECT="${TENQ_PROJECT:-tenq}"
TENQ_JOBS_LOG="${TENQ_JOBS_LOG:-/var/log/tenq-jobs.log}"
TENQ_JOBS_STATE="${TENQ_JOBS_STATE:-/var/lib/tenq-jobs}"
TENQ_JOBS_LOCKDIR="${TENQ_JOBS_LOCKDIR:-/run/lock}"
TENQ_JOBS_RETRY_DELAYS="${TENQ_JOBS_RETRY_DELAYS:-10 30}"
# How the in-container request is executed (overridable for tests only).
TENQ_JOBS_EXEC="${TENQ_JOBS_EXEC:-docker compose -f $TENQ_REPO_DIR/deploy/docker-compose.production.yml --project-name $TENQ_PROJECT exec -T app}"

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s %s\n' "$(ts)" "$*" >> "$TENQ_JOBS_LOG" 2>/dev/null || printf '%s %s\n' "$(ts)" "$*"; }
alert() { log "ALERT $*"; command -v logger >/dev/null 2>&1 && logger -t tenq-jobs -p user.err "$*" || true; }
mkdir -p "$TENQ_JOBS_STATE" "$TENQ_JOBS_LOCKDIR" 2>/dev/null || true

JOB="${1:-}"
case "$JOB" in
  expire-orders)          PATH_Q="expire-orders";                    MAX_AGE=3600 ;;
  dispatch-notifications) PATH_Q="dispatch-notifications";           MAX_AGE=1800 ;;
  publish-scheduled)      PATH_Q="publish-scheduled?revalidate=true"; MAX_AGE=1800 ;;
  check)
    now=$(date +%s); bad=0
    for j in expire-orders:3600 dispatch-notifications:1800 publish-scheduled:1800; do
      n=${j%%:*}; age=${j##*:}; f="$TENQ_JOBS_STATE/$n.ok"
      if [ ! -f "$f" ]; then alert "job $n has never succeeded"; bad=1; continue; fi
      last=$(cat "$f" 2>/dev/null || echo 0)
      [ $((now - last)) -gt "$age" ] && { alert "job $n last succeeded $((now - last)) s ago (limit $age s)"; bad=1; }
    done
    [ $bad -eq 0 ] && log "check: all jobs fresh"
    exit $((bad * 4)) ;;
  *) echo "usage: $0 expire-orders | dispatch-notifications | publish-scheduled | check" >&2; exit 2 ;;
esac

# --- duplicate-run protection (host layer) -------------------------------------------------------
LOCK="$TENQ_JOBS_LOCKDIR/tenq-job-$JOB.lock"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  if ! flock -n 9; then log "$JOB skipped: previous run still active"; exit 0; fi
else
  if ! mkdir "$LOCK.d" 2>/dev/null; then
    # stale lock (crashed run) older than 15 min is reclaimed; otherwise skip
    if [ -n "$(find "$LOCK.d" -maxdepth 0 -mmin +15 2>/dev/null)" ]; then rm -rf "$LOCK.d"; mkdir "$LOCK.d" || exit 0
    else log "$JOB skipped: previous run still active"; exit 0; fi
  fi
  trap 'rm -rf "$LOCK.d"' EXIT INT TERM
fi

# --- the request, inside the application container ----------------------------------------------
JS='const [job,q]=[process.argv[1],process.argv[2]];const ac=new AbortController();setTimeout(()=>ac.abort(),90000).unref();
fetch("http://127.0.0.1:3000/api/internal/cron/"+q,{method:"POST",signal:ac.signal,headers:{authorization:"Bearer "+(process.env.CRON_SECRET||"")}})
.then(async r=>{let b={};try{b=await r.json()}catch{};const s={http:r.status,success:!!b.success};
if(job==="expire-orders")s.expired=b.expired;
if(job==="dispatch-notifications"){s.examined=b.examined;s.results=b.results||{}}
if(job==="publish-scheduled"&&b.scheduler){s.published=b.scheduler.publishedCount;s.failed=b.scheduler.failedCount;s.errors=(b.scheduler.errors||[]).length;s.leasesRecovered=b.scheduler.expiredLeasesRecovered}
console.log(JSON.stringify(s));
const partial=(s.failed>0)||(s.errors>0);
if(r.status===401||(r.status===500&&/misconfigur|secret/i.test(String(b.error||""))))process.exit(3);
process.exit(r.ok&&b.success&&!partial?0:1)})
.catch(e=>{console.log(JSON.stringify({error:String(e.name==="AbortError"?"timeout":(e.cause&&e.cause.code)||e.code||"request failed").slice(0,60)}));process.exit(1)})'

attempt=1; delays="$TENQ_JOBS_RETRY_DELAYS"
while :; do
  # shellcheck disable=SC2086
  out=$($TENQ_JOBS_EXEC node -e "$JS" "$JOB" "$PATH_Q" 2>&1); rc=$?
  out=$(printf '%s' "$out" | tail -1 | cut -c1-400)
  if [ $rc -eq 0 ]; then
    log "$JOB ok attempt=$attempt $out"; date +%s > "$TENQ_JOBS_STATE/$JOB.ok"
    case "$JOB:$out" in dispatch-notifications:*FAILED_PERMANENT*) alert "$JOB: notifications reached FAILED_PERMANENT $out";; esac
    exit 0
  fi
  if [ $rc -eq 3 ]; then alert "$JOB not retryable (authentication / configuration) $out"; exit 3; fi
  set -- $delays
  if [ $# -eq 0 ]; then alert "$JOB FAILED after $attempt attempt(s): $out"; exit 1; fi
  log "$JOB attempt=$attempt failed rc=$rc $out; retrying in ${1}s"
  sleep "$1"; shift; delays="$*"; attempt=$((attempt + 1))
done
