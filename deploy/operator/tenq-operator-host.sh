#!/usr/bin/env sh
# ==============================================================================
# 10Q CHALLENGE — host wrapper for the one-off OPERATOR container (Phase 4.6). Run as root on the VPS.
# The host needs Docker only (no Node.js). Each call starts ONE short-lived container:
#   * network     : only the project's internal network "<project>_db" (no internet, no published port);
#                   the blocklist command runs with --network none
#   * user        : uid 1001 (owner of the data volume); read-only root filesystem; all capabilities
#                   dropped; no-new-privileges; pids / memory limits
#   * mounts      : only what the command class needs (below). NEVER the Docker socket.
#   * secrets     : read by Docker from the 0600 env files at run time; never baked into the image,
#                   never on the command line, never printed by the tools.
#
#   tenq-operator-host.sh [wrapper options] <command> [tool arguments]
#     commands   : see "help" (health, migrations, migrate, password-policy, password-blocklist, init,
#                  owner-create, owner-assign, owner-replace, credential-status, admin-role-remove,
#                  payu-readiness, backup)
#     options    : --restore-volume <docker volume>   mounted at /restore          (backup restore)
#                  --preserve-volume <docker volume>  mounted at /preserve         (destructive restore)
#                  --live-data                        mount the live data volume at /data-live (destructive restore)
#
# Configuration (environment or /etc/tenq-operator.conf, shell syntax, root 0600):
#   TENQ_REPO_DIR=/opt/tenq/app            release checkout (deploy/env, deploy/tls)
#   TENQ_PROJECT=tenq                      compose project name (volumes tenq_app_data, network tenq_db)
#   TENQ_OPERATOR_IMAGE=tenq-operator:release
#   TENQ_CONFIG_DIR=/srv/tenq-config       holds password-blocklist.json
#   TENQ_BACKUP_DIR=/srv/tenq-backups      backup root
#   TENQ_BACKUP_KEY_DIR=/etc/tenq-backup/keys
#   TENQ_CONTENT_DIR=/srv/tenq-content-approved   frozen approved content (initialization only)
# Confirmation tokens are passed through only when set in the caller's environment:
#   TENQ_INIT_CONFIRM, TENQ_MIGRATE_CONFIRM, TENQ_REPLACE_CONFIRM
# ==============================================================================
set -eu
CONF="${TENQ_OPERATOR_CONF:-/etc/tenq-operator.conf}"
# shellcheck disable=SC1090
[ -r "$CONF" ] && . "$CONF"
TENQ_REPO_DIR="${TENQ_REPO_DIR:-/opt/tenq/app}"
TENQ_PROJECT="${TENQ_PROJECT:-tenq}"
TENQ_OPERATOR_IMAGE="${TENQ_OPERATOR_IMAGE:-tenq-operator:release}"
TENQ_CONFIG_DIR="${TENQ_CONFIG_DIR:-/srv/tenq-config}"
TENQ_BACKUP_DIR="${TENQ_BACKUP_DIR:-/srv/tenq-backups}"
TENQ_BACKUP_KEY_DIR="${TENQ_BACKUP_KEY_DIR:-/etc/tenq-backup/keys}"
TENQ_CONTENT_DIR="${TENQ_CONTENT_DIR:-/srv/tenq-content-approved}"

die() { printf '[tenq-operator-host] REFUSED: %s\n' "$*" >&2; exit 2; }
vol_ok() { case "$1" in ''|*[!a-z0-9_.-]*) return 1;; esac; case "$1" in "${TENQ_PROJECT}_pg_data"|"${TENQ_PROJECT}_caddy_data"|"${TENQ_PROJECT}_caddy_config") return 1;; esac; return 0; }

EXTRA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --restore-volume)  vol_ok "${2:-}" || die "invalid --restore-volume"; EXTRA="$EXTRA -v $2:/restore"; shift 2;;
    --preserve-volume) vol_ok "${2:-}" || die "invalid --preserve-volume"; EXTRA="$EXTRA -v $2:/preserve"; shift 2;;
    --live-data)       EXTRA="$EXTRA -v ${TENQ_PROJECT}_app_data:/data-live"; shift;;
    --*)               die "unknown wrapper option $1";;
    *) break;;
  esac
done
CMD="${1:-help}"; [ $# -gt 0 ] && shift

ENV_DIR="$TENQ_REPO_DIR/deploy/env"
CA="$TENQ_REPO_DIR/deploy/tls/ca.crt"
BL="$TENQ_CONFIG_DIR/password-blocklist.json"
NET="${TENQ_PROJECT}_db"
DATA="${TENQ_PROJECT}_app_data"

BASE="--rm -i --user 1001:1001 --read-only --tmpfs /tmp:rw,size=256m,mode=1777 --mount type=volume,dst=/scratch
      --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 256 --memory 1g
      -e NODE_ENV=production -e TMPDIR=/scratch"
TOKENS=""
for t in TENQ_INIT_CONFIRM TENQ_MIGRATE_CONFIRM TENQ_REPLACE_CONFIRM; do eval "v=\${$t:-}"; [ -n "$v" ] && TOKENS="$TOKENS -e $t"; done
export TENQ_INIT_CONFIRM TENQ_MIGRATE_CONFIRM TENQ_REPLACE_CONFIRM 2>/dev/null || true

need() { [ -e "$1" ] || die "$1 not found"; }
app_env() {
  need "$ENV_DIR/app.env"; need "$CA"
  # A bind mount of a missing file makes Docker create a DIRECTORY at that path (Docker Desktop always;
  # older engines with the short -v syntax). Refuse clearly instead of failing later inside the tools.
  if [ -e "$BL" ] && [ ! -f "$BL" ]; then die "$BL exists but is not a regular file (remove the empty directory Docker created, then run: $0 password-blocklist --out /run/tenq-config/password-blocklist.json)"; fi
  if [ -e "$CA" ] && [ ! -f "$CA" ]; then die "$CA exists but is not a regular file"; fi
  printf -- '--network %s --env-file %s -e DATA_STORE_DIR=/data -e PGSSLROOTCERT=/run/tenq-tls/ca.crt -e PASSWORD_BLOCKLIST_FILE=/run/tenq-config/password-blocklist.json -v %s:/data -v %s:/run/tenq-tls/ca.crt:ro' \
    "$NET" "$ENV_DIR/app.env" "$DATA" "$CA"
  [ -f "$BL" ] && printf -- ' -v %s:/run/tenq-config/password-blocklist.json:ro' "$BL"
  return 0
}

case "$CMD" in
  help) RUN="--network none";;
  health|migrations|password-policy|payu-readiness|credential-status|admin-role-remove|owner-create|owner-assign|owner-replace|question-series-migrate|legacy-site-import|academic-upgrade|test-series-upgrade)
    RUN="$(app_env)";;
  init)
    RUN="$(app_env)"
    [ -d "$TENQ_CONTENT_DIR" ] && RUN="$RUN -v $TENQ_CONTENT_DIR:/content:ro"
    [ -d "$TENQ_BACKUP_DIR" ] && RUN="$RUN -v $TENQ_BACKUP_DIR:/backups:ro";;
  migrate)
    RUN="$(app_env) -v $TENQ_BACKUP_DIR:/backups:ro";;
  password-blocklist)
    [ -d "$TENQ_CONFIG_DIR" ] || die "$TENQ_CONFIG_DIR does not exist (owner 1001, mode 0700)"
    RUN="--network none -v $TENQ_CONFIG_DIR:/run/tenq-config";;
  backup)
    need "$ENV_DIR/postgres.env"; need "$ENV_DIR/backup.env"; need "$CA"
    [ -d "$TENQ_BACKUP_DIR" ] || die "$TENQ_BACKUP_DIR does not exist"
    DMODE=":ro"; case "${1:-}" in restore) DMODE="";; esac   # restore may need /data for --replace checks only via /data-live
    RUN="--network $NET --env-file $ENV_DIR/postgres.env --env-file $ENV_DIR/backup.env -e PGHOST=postgres -e PGSSLMODE=verify-full
         -e PGSSLROOTCERT=/run/tenq-tls/ca.crt -e DATA_STORE_DIR=/data -e BACKUP_ROOT=/backups
         -v $DATA:/data$DMODE -v $TENQ_BACKUP_DIR:/backups -v $CA:/run/tenq-tls/ca.crt:ro"
    [ -d "$TENQ_BACKUP_KEY_DIR" ] && RUN="$RUN -v $TENQ_BACKUP_KEY_DIR:/run/tenq-backup-keys:ro";;
  *) die "unknown command $CMD (run: $0 help)";;
esac

# shellcheck disable=SC2086
exec docker run $BASE $RUN $EXTRA $TOKENS "$TENQ_OPERATOR_IMAGE" "$CMD" "$@"
