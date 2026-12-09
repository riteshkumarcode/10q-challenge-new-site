#!/usr/bin/env sh
# ==============================================================================
# 10Q CHALLENGE — host-side backup wrapper (Phase 4.3). OPERATOR-RUN on the server (cron / manual).
#
# Runs the backup tool container (service "backup", profile "backup" in
# deploy/docker-compose.production.yml). Never prints secrets.
#
#   tenq-backup-host.sh check              validate the configuration (no backup taken)
#   tenq-backup-host.sh keygen             create the encryption key in $TENQ_BACKUP_KEY_DIR (once)
#   tenq-backup-host.sh init               create the backup root layout in $TENQ_BACKUP_DIR (once)
#   tenq-backup-host.sh daily [--quiesce]  backup -> verify -> prune --apply -> optional off-site copy
#   tenq-backup-host.sh backup [args]      one backup (e.g. --protect --label before-release-x)
#   tenq-backup-host.sh health             status --deep (exit 4 = unhealthy; wire to monitoring)
#   tenq-backup-host.sh verify|status|prune|protect|restore [args]   passed to the tool unchanged
#
# Configuration: /etc/tenq-backup/backup.conf (or $TENQ_BACKUP_CONF), shell syntax, root-owned 0600:
#   TENQ_REPO_DIR=/opt/tenq/app             repository checkout containing deploy/
#   TENQ_BACKUP_DIR=/srv/tenq-backups       backup destination (NOT inside Docker volumes; ideally a
#                                           separate disk / mount), owned by uid 1001, mode 0700
#   TENQ_BACKUP_KEY_DIR=/etc/tenq-backup/keys   holds backup.key (0600, uid 1001)
#   TENQ_OFFSITE_CMD=""                     OPTIONAL command run after a verified backup to copy
#                                           $TENQ_BACKUP_DIR/backups/<id> off the server, e.g. an rclone
#                                           or restic invocation configured by the owner. Receives the
#                                           backup directory as $1. Empty = no off-site copy (logged).
# Nothing is assumed: every value is checked and the script refuses to run when one is missing.
# ==============================================================================
set -eu
CONF="${TENQ_BACKUP_CONF:-/etc/tenq-backup/backup.conf}"
say() { printf '%s [tenq-backup-host] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { say "REFUSED: $*" >&2; command -v logger >/dev/null 2>&1 && logger -t tenq-backup -p user.err "$*" || true; exit 2; }

[ -r "$CONF" ] || die "configuration $CONF not found (see deploy/docs/BACKUP_GUIDE.md)"
# shellcheck disable=SC1090
. "$CONF"
: "${TENQ_REPO_DIR:?TENQ_REPO_DIR not set in $CONF}"
: "${TENQ_BACKUP_DIR:?TENQ_BACKUP_DIR not set in $CONF}"
: "${TENQ_BACKUP_KEY_DIR:?TENQ_BACKUP_KEY_DIR not set in $CONF}"
TENQ_OFFSITE_CMD="${TENQ_OFFSITE_CMD:-}"
export TENQ_BACKUP_DIR TENQ_BACKUP_KEY_DIR

COMPOSE_FILE="$TENQ_REPO_DIR/deploy/docker-compose.production.yml"
[ -f "$COMPOSE_FILE" ] || die "$COMPOSE_FILE not found"
[ -f "$TENQ_REPO_DIR/deploy/env/postgres.env" ] || die "deploy/env/postgres.env missing"
[ -f "$TENQ_REPO_DIR/deploy/env/backup.env" ] || die "deploy/env/backup.env missing (copy deploy/env/backup.env.example)"
[ -d "$TENQ_BACKUP_DIR" ] || die "backup destination $TENQ_BACKUP_DIR does not exist (create it on a separate disk/mount; owner 1001, mode 0700)"
[ -d "$TENQ_BACKUP_KEY_DIR" ] || die "key directory $TENQ_BACKUP_KEY_DIR does not exist"
case "$TENQ_BACKUP_DIR" in /var/lib/docker/*) die "TENQ_BACKUP_DIR must not be inside Docker's own storage";; esac

APP_VERSION="$(git -C "$TENQ_REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
dc() { docker compose -f "$COMPOSE_FILE" --project-name tenq "$@"; }
tool() { dc --profile backup run --rm --no-deps -T -e "BACKUP_APP_VERSION=git-$APP_VERSION" backup "$@"; }

cmd="${1:-}"; [ $# -gt 0 ] && shift
case "$cmd" in
  check)
    dc --profile backup config --quiet || die "compose configuration invalid"
    say "configuration OK: destination $TENQ_BACKUP_DIR, key dir $TENQ_BACKUP_KEY_DIR, app git-$APP_VERSION, off-site: ${TENQ_OFFSITE_CMD:+configured}${TENQ_OFFSITE_CMD:-NOT configured}" ;;
  keygen)
    [ -e "$TENQ_BACKUP_KEY_DIR/backup.key" ] && die "$TENQ_BACKUP_KEY_DIR/backup.key already exists (never overwrite a key)"
    docker run --rm --user 1001:1001 -v "$TENQ_BACKUP_KEY_DIR:/k" --entrypoint /usr/local/bin/tenq-backup tenq-backup:local keygen --out /k/backup.key
    say "key created. Make an OFFLINE copy now; without it encrypted backups cannot be restored." ;;
  init) tool init ;;
  daily)
    QUIESCE=0; [ "${1:-}" = "--quiesce" ] && QUIESCE=1
    if [ $QUIESCE -eq 1 ]; then
      say "quiesce: stopping the application for a fully consistent cross-store snapshot"
      dc stop app
      trap 'say "restarting the application"; dc start app >/dev/null' EXIT
    fi
    out="$(tool backup --tier daily)" || { say "BACKUP FAILED"; printf '%s\n' "$out"; logger -t tenq-backup -p user.err "daily backup failed" 2>/dev/null || true; exit 1; }
    printf '%s\n' "$out"
    id="$(printf '%s\n' "$out" | sed -n 's/^BACKUP_ID=//p')"
    [ -n "$id" ] || { say "no backup id reported"; exit 1; }
    if [ $QUIESCE -eq 1 ]; then dc start app >/dev/null; trap - EXIT; say "application restarted"; fi
    tool verify --backup "$id" || { say "VERIFY FAILED for $id"; logger -t tenq-backup -p user.err "verify failed $id" 2>/dev/null || true; exit 3; }
    tool prune --apply
    if [ -n "$TENQ_OFFSITE_CMD" ]; then
      sh -c "$TENQ_OFFSITE_CMD \"\$1\"" offsite "$TENQ_BACKUP_DIR/backups/$id" || { say "OFF-SITE COPY FAILED for $id"; exit 5; }
      say "off-site copy done for $id"
    else
      say "WARNING: no off-site copy configured (TENQ_OFFSITE_CMD empty): a server loss would lose the backups too"
    fi
    say "daily backup $id complete and verified" ;;
  health) tool status --deep "$@" ;;
  backup|verify|status|prune|protect|restore) tool "$cmd" "$@" ;;
  *) sed -n '2,30p' "$0"; exit 2 ;;
esac
