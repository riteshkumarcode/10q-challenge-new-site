#!/usr/bin/env sh
# ==============================================================================
# 10Q CHALLENGE — PostgreSQL TLS material for the Docker network (Phase 4.2). OWNER / OPERATOR-RUN.
#
# Creates a PRIVATE certificate authority and a server certificate for the PostgreSQL container:
#   <out>/ca.crt      trust anchor given to the application (PGSSLROOTCERT)      — public
#   <out>/ca.key      CA private key — move OFF the server after generation (needed only to re-issue)
#   <out>/server.crt  PostgreSQL server certificate, SAN DNS:postgres (the Compose service name)
#   <out>/server.key  PostgreSQL server private key (mode 0600)
# The application verifies the chain AND the host name "postgres" (rejectUnauthorized: true).
#
# Usage: sh deploy/scripts/generate-pg-tls.sh [out-dir=deploy/tls] [hostname=postgres] [days=825]
# Refuses to overwrite existing material. All files are created in a private temporary directory and
# moved into place only after every step succeeded (no partial output). Prints no key material.
# ==============================================================================
set -eu
# Git Bash on Windows would rewrite "/CN=..." into a file-system path; harmless elsewhere.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
OUT="${1:-deploy/tls}"
HOST="${2:-postgres}"
DAYS="${3:-825}"
umask 077
for f in ca.key ca.crt server.key server.crt; do
  if [ -e "$OUT/$f" ]; then echo "REFUSED: $OUT/$f already exists (remove it deliberately to re-issue)" >&2; exit 2; fi
done
mkdir -p "$OUT"
# Private work directory next to the output (same file system, so the final mv is atomic).
WORK="$OUT/.tls-work-$$"
mkdir -m 700 "$WORK"
cleanup() { rm -f "$WORK"/ca.key "$WORK"/ca.crt "$WORK"/ca.srl "$WORK"/server.key "$WORK"/server.csr "$WORK"/server.crt "$WORK"/ext.cnf "$WORK"/openssl.log; rmdir "$WORK" 2>/dev/null || true; }
trap cleanup EXIT
run() { if ! "$@" >>"$WORK/openssl.log" 2>&1; then echo "FAILED: $1 $2" >&2; cat "$WORK/openssl.log" >&2; exit 1; fi; }

printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$HOST" > "$WORK/ext.cnf"

run openssl req -x509 -new -newkey rsa:3072 -nodes -sha256 -days 3650 \
  -keyout "$WORK/ca.key" -out "$WORK/ca.crt" -subj "/CN=10Q Challenge internal PostgreSQL CA" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign"
run openssl req -new -newkey rsa:3072 -nodes -sha256 -keyout "$WORK/server.key" -out "$WORK/server.csr" -subj "/CN=$HOST"
run openssl x509 -req -in "$WORK/server.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial \
  -out "$WORK/server.crt" -days "$DAYS" -sha256 -extfile "$WORK/ext.cnf"
run openssl verify -CAfile "$WORK/ca.crt" "$WORK/server.crt"

for f in ca.key ca.crt server.key server.crt; do mv "$WORK/$f" "$OUT/$f"; done
chmod 0644 "$OUT/ca.crt" "$OUT/server.crt"; chmod 0600 "$OUT/ca.key" "$OUT/server.key"
echo "OK: server certificate verified against the new CA"
echo "server certificate SAN: $(openssl x509 -in "$OUT/server.crt" -noout -ext subjectAltName 2>/dev/null | tail -1 | tr -d ' ')"
echo "expires: $(openssl x509 -in "$OUT/server.crt" -noout -enddate | cut -d= -f2)"
echo "NEXT: move $OUT/ca.key to offline storage; keep ca.crt, server.crt, server.key on the server."
