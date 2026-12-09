# 10Q Challenge — Production Deployment Runbook (Hostinger KVM 4, Docker)

**Status:** prepared and rehearsed on disposable synthetic stacks (Phase 4.6). **Not executed on the VPS.**

**Supersedes** `deploy/10Q_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (Phase 4.5, git-ignored) and the legacy guides listed in [../README.md](../README.md) §4.

**Companion documents (all in `deploy/docs/`):**

| Topic | Document |
|---|---|
| Environment variables | [ENVIRONMENT_INVENTORY.md](ENVIRONMENT_INVENTORY.md) |
| Database roles | [DATABASE_ROLES.md](DATABASE_ROLES.md) |
| Operator tools | [OPERATOR_CONTAINER.md](OPERATOR_CONTAINER.md) |
| Initialization | [INITIALIZATION.md](INITIALIZATION.md) |
| Super Admin | [SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) |
| Bootstrap marker | [BOOTSTRAP_MARKER.md](BOOTSTRAP_MARKER.md) |
| Password blocklist | [PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md) |
| Backups | [BACKUP_GUIDE.md](BACKUP_GUIDE.md) |
| Restores | [RESTORE_GUIDE.md](RESTORE_GUIDE.md) |
| Scheduled jobs | [SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) |
| HTTPS / PayU sequence | [PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md) |
| Rollback | [ROLLBACK.md](ROLLBACK.md) |

## 0. Conventions

**Roles:**
- **Owner:** approves every gate and is present for confirmed steps.
- **Operator:** types the commands.

**Gates G0 to G9.** Each gate needs the owner's written approval (date, name, the evidence reviewed). Record it in `/root/tenq-deploy-log.md`.

**Step format.** Every step gives: **Run**, **Expect**, **Stop if**.

**Secrets:**
- Generated on the VPS straight into 0600 files.
- Never printed, pasted, screenshotted or put in chat.
- **Never run `docker compose config` without `--quiet`**: it prints every secret from the env files.

**Shell helpers.** Run as root (`sudo -i`):

```sh
export TENQ=/opt/tenq/app
DC="docker compose -f $TENQ/deploy/docker-compose.production.yml --project-name tenq"
H="sh $TENQ/deploy/backup/tenq-backup-host.sh"
# tenq-operator: installed at B-7 (deploy/operator/tenq-operator-host.sh)
pg_admin() { $DC exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@"' sh "$@"; }
```

**Forbidden at all times:**
- `docker compose down -v`, `docker volume rm tenq_*`, `docker system prune --volumes`;
- `git add .`, `reset --hard`, `clean`;
- starting `app` before D-5;
- setting `SETUP_ADMIN_SECRET`;
- copying a development or acceptance store into `/data`;
- Node.js on the host;
- mounting the Docker socket into any container;
- an internal certificate or a hosts-file override in place of public HTTPS;
- `TENQ_SITE_MODE=public` before G9.

**Step map: Phase 4.4 §12 → this runbook**

| §12 step | Runbook |
|---|---|
| 1 | A-1 |
| 2 | A-2 |
| 3 | A-3 |
| 4 | B-7 |
| 5 | D-1 to D-3 |
| 6 | C-3 and D-6 |
| 7 | F-1 |
| 8 | H-3 |
| 9 | G-5 |
| 10 | G-1 (sandbox) and H-5 (live) |
| 11 | **Split in Phase 4.6:** DNS at E-2 (behind the gate); public launch at I-1 |

---

## A. Preparation (off the VPS)

### A-1 Owner decisions — **G0**

Record each decision in the decision register with date and signature:
- D-1 Super Admin person;
- D-7, P7, D-10 (the 4 December catalogue edits), D-11;
- PayU merchant history (O-5), GST (O-12), launch coupons (O-8);
- e-mail provider and sender domain;
- off-site backup target;
- D8 (video completion policy);
- C-13 HSTS `includeSubDomains`;
- alert routing ([SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) §4);
- job intervals (defaults in `deploy/scheduler/tenq-jobs.cron`).

**Stop if:** any decision is open.

### A-2 Code review and commit

1. Review `deploy/release/RELEASE_MANIFEST.md`.
2. Stage **explicit paths only**, as listed in the manifest's production-required set. Never `git add .`.
3. Commit the 4 December catalogue edits separately, or leave them out, as D-10 decides.
4. **The `deploy/10Q_*.md` reports are git-ignored on purpose.** The tracked operating documents are `deploy/docs/*.md` and `deploy/README.md`.
5. Push and tag. Record the result as `APPROVED_SHA`.

**Verify.** A fresh clone of the tag contains:
- `Dockerfile`, `.dockerignore`;
- `deploy/docs/DEPLOYMENT_RUNBOOK.md`, `deploy/operator/Dockerfile`, `deploy/postgres/initdb/10-tenq-app-role.sh`, `deploy/caddy/gate-prelaunch.caddy`, `deploy/scheduler/tenq-jobs.sh`;
- `scripts/prod-init/tenq-prod-init.js`, `scripts/operator/tenq-db.js`, `scripts/replace-owner-admin.js`;
- `frontend/lib/config/production-env.ts`.

### A-3 Images and regression

In a clean clone at `APPROVED_SHA`:
```sh
docker build --pull -t tenq-app:release-check .
docker build -f deploy/backup/Dockerfile -t tenq-backup:release-check .
docker build -f deploy/operator/Dockerfile --build-arg RELEASE_COMMIT=$(git rev-parse --short HEAD) -t tenq-operator:release-check .
TENQ_APP_IMAGE=tenq-app:release-check TENQ_BACKUP_IMAGE=tenq-backup:release-check TENQ_OPERATOR_IMAGE=tenq-operator:release-check \
  node scripts/test-deploy-stack-phase4-6.js
node scripts/test-owner-replacement-phase4-6.js
```
Then run the Phase 4.3 and 4.4 suites listed in the Phase 4.6 report.

**Expect:** 0 failed.

### A-4 Linux VM rehearsal (disposable Ubuntu 24.04, synthetic values)

Run B-2 to G-5 of this runbook exactly as written. Use synthetic secrets, a synthetic content export and a test mailbox, with a **disposable public test domain** for the E steps if one is available. Otherwise skip E and record that.

**Additionally verify the Linux-only behaviour.** On Docker Desktop for Windows this could not be asserted. On Linux:
- `$DC up --no-start` **without** the blocklist file must fail;
- no directory may appear at `/srv/tenq-config/password-blocklist.json`.

### A-5 E-mail provider (blocker B-5)

1. Create the provider account and an API key with sending scope only.
2. Add SPF, DKIM and DMARC for the sender domain. These are TXT/CNAME records only; the A records are untouched.

**Stop if:** the domain is not verified.

### A-6 Content freeze (blocker B-6)

1. Export the approved launch content: the 10 JSON stores, plus the approved PDFs.
2. Produce `manifest.json` (`{"files": {"<name>": "<sha256>"}}`).
3. Verify it twice, with two different tools.

**Stop if:** anything outside the approved list is present.

### A-7 Secret custody

Name the vault entries:
- the SSH key;
- the backup key's offline copy (two people know where it is);
- the PostgreSQL CA key;
- the PayU and e-mail key holders;
- the pre-launch gate password.

### **G1:** the owner approves work on the VPS

---

## B. VPS infrastructure

### B-1 Provision

Create a Hostinger KVM 4 with the **Ubuntu 24.04 plain OS template**: no panel, no Docker marketplace panel. Use an SSH key.

**Verify:** `lsb_release -ds; nproc; free -g; df -h /` shows 24.04, 4 CPUs, about 16 GB RAM and about 190 GB disk.

### B-2 Harden

```sh
adduser --disabled-password --gecos "" tenqops && usermod -aG sudo tenqops     # then install the operator's SSH key
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config && systemctl reload ssh
apt-get update && apt-get -y full-upgrade && apt-get -y install ufw unattended-upgrades git openssl cron util-linux
ufw default deny incoming && ufw default allow outgoing && ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
timedatectl set-timezone Asia/Kolkata
```

**Verify:**
- a key login as `tenqops` works **before** you close the root session;
- `ufw status` shows only 22, 80, 443 and 443/udp.

Only Caddy publishes ports. Docker-published ports bypass `ufw`.

### B-3 Docker Engine and Compose plugin (Docker's apt repository)

```sh
install -m 0755 -d /etc/apt/keyrings && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list
apt-get update && apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
docker version && docker compose version && docker run --rm hello-world
```

### B-4 Directories and approved content

```sh
install -d -m 0755 /opt/tenq
install -d -o 1001 -g 1001 -m 0700 /srv/tenq-config /srv/tenq-backups
install -d -m 0755 /etc/tenq-backup && install -d -o 1001 -g 1001 -m 0700 /etc/tenq-backup/keys
install -d -o 1001 -g 1001 -m 0750 /srv/tenq-content-approved
```

Copy the A-6 export into `/srv/tenq-content-approved`, run `chown -R 1001:1001` on it, and run `sha256sum -c` against the manifest.

**Stop if:** any file mismatches.

### B-5 Release checkout

```sh
git clone --branch <release tag> <release remote URL> $TENQ
git -C $TENQ rev-parse HEAD          # = APPROVED_SHA
git -C $TENQ status --porcelain | wc -l   # 0
```

Use a read-only deploy key if the remote needs credentials. Never put a token in the URL.

### B-6 PostgreSQL TLS material

```sh
cd $TENQ && sh deploy/scripts/generate-pg-tls.sh deploy/tls postgres 825
```

**Expect:** `server certificate SAN: DNS:postgres`.

**Then:** move `deploy/tls/ca.key` into the vault and run `shred -u deploy/tls/ca.key`.

**Verify:** `stat -c '%a %n' deploy/tls/*` shows 644 for `ca.crt` and `server.crt`, 600 for `server.key`, and no `ca.key`.

### B-7 Operator image and banned-password file (step 4) — **before any `docker compose up`**

```sh
cd $TENQ && docker build -f deploy/operator/Dockerfile --build-arg RELEASE_COMMIT=$(git rev-parse --short HEAD) -t tenq-operator:release .
install -m 0755 deploy/operator/tenq-operator-host.sh /usr/local/sbin/tenq-operator
tenq-operator password-blocklist --out /run/tenq-config/password-blocklist.json
tenq-operator password-blocklist --verify /run/tenq-config/password-blocklist.json
test -f /srv/tenq-config/password-blocklist.json && stat -c '%a %u' /srv/tenq-config/password-blocklist.json   # 600 1001
```

**Stop if:** `--verify` fails, or the path is not a regular file. See [PASSWORD_BLOCKLIST.md](PASSWORD_BLOCKLIST.md).

### B-8 Environment files

```sh
cd $TENQ/deploy/env && umask 077
cp app.env.example app.env && cp postgres.env.example postgres.env && cp backup.env.example backup.env && cp caddy.env.example caddy.env
setv() { K="$1" V="$2" awk 'BEGIN{FS=OFS="="} $1==ENVIRON["K"]{$0=ENVIRON["K"]"="ENVIRON["V"]; f=1} {print} END{if(!f) print ENVIRON["K"]"="ENVIRON["V"]}' "$3" > "$3.tmp" && mv "$3.tmp" "$3"; }
for k in JWT_SECRET CRON_SECRET INTERNAL_REVALIDATION_SECRET; do setv "$k" "$(openssl rand -base64 48 | tr -d '\n')" app.env; done
APPPW="$(openssl rand -hex 32)"
setv DATABASE_URL "postgresql://tenq_app:${APPPW}@postgres:5432/tenq" app.env
setv TENQ_APP_DB_PASSWORD "$APPPW" postgres.env; unset APPPW              # the same value in both files
setv POSTGRES_PASSWORD "$(openssl rand -hex 32)" postgres.env             # tenq_dba (template default user)
setv PAYU_ENV sandbox app.env
umask 022
```

**Owner-typed values** (`sudo nano`): `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` and, optionally, D8.

**Gate credentials** (`caddy.env`): run `docker run --rm -it caddy:2 caddy hash-password`, type the password, and put the hash and the user name in `caddy.env`. The hash **must be single-quoted** (`TENQ_PRELAUNCH_PASSWORD_HASH='$2a$14$...'`): Docker Compose interpolates `$` in env files and otherwise corrupts it. **Required check** (prints `1`, never the hash): `grep -Ec "^TENQ_PRELAUNCH_PASSWORD_HASH='[\$]2[aby][\$][0-9]{2}[\$][./A-Za-z0-9]{53}'\$" /opt/tenq/deploy/env/caddy.env`. Anything other than `1` means: fix the quoting before starting Caddy. A successful login does **not** prove the quoting is right: an unquoted hash survives by chance when its salt starts with a digit, `.` or `/` (about 1 in 6 hashes, Phase D O-3), and is corrupted otherwise. Unquoted, Compose also prints the hash text in a `variable is not set` warning on every command (Phase E), so it leaks into terminal and CI logs. After Caddy starts, check that an unauthenticated request returns 401, a wrong password returns 401 and the correct one returns 200. See [PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md) §2.

**Verify:** [ENVIRONMENT_INVENTORY.md](ENVIRONMENT_INVENTORY.md) §K. Every required variable is set, every file is mode 600, and no forbidden variable is present.

### B-9 Backup host configuration

Write `/etc/tenq-backup/backup.conf` as in [BACKUP_GUIDE.md](BACKUP_GUIDE.md) §3, with `TENQ_OFFSITE_CMD=""` until G-6.

### **G2:** the owner approves building images and starting PostgreSQL

---

## C. Database first; the application is NOT started

### C-1 Build images

```sh
cd $TENQ && $DC build --pull app && $DC --profile backup build backup
docker run --rm --entrypoint cat tenq-app:production /app/BUILD_APP_URL        # https://10qchallenge.in
docker tag tenq-app:production tenq-app:release-$(git rev-parse --short HEAD)
docker tag tenq-operator:release tenq-operator:release-$(git rev-parse --short HEAD)
```

### C-2 Create the stack, start PostgreSQL (roles are created automatically)

```sh
$DC up --no-start
$DC start postgres
docker run --rm -v tenq_app_data:/data node:24-bookworm-slim sh -c 'chown 1001:1001 /data && chmod 0750 /data && ls -A /data | wc -l'
```

**Expect:**
- `$DC ps` shows `postgres` healthy;
- the logs show `[tenq-initdb] application role created (non-superuser) …`;
- `/data` is empty, with the `0` printed.

**Verify:**
```sh
pg_admin -d tenq -Atc "SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname='tenq_app'"   # f|f|f
pg_admin -d tenq -Atc "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='tenq'"              # tenq_app
pg_admin -d tenq -Atc "SHOW ssl"                                                                            # on
docker port tenq-postgres-1; ss -ltnp | grep -c ':5432'                                                     # nothing; 0
$DC ps -a app                                                                                               # created (not running)
```

**Stop if:** the initdb script failed (R-C), a port is published, or `app` is running.

### C-3 Startup-gate refusal test

```sh
docker run --rm --network none --env-file $TENQ/deploy/env/app.env -e NODE_ENV=production -e DATA_STORE_DIR=/tmp/gate-test tenq-app:production; echo "exit=$?"
```

**Expect:** `PASSWORD_BLOCKLIST_FILE is not set` (names only) and `exit=78`.

### C-4 Backup tooling

```sh
$H keygen    # then make the OFFLINE copy (owner custody)
$H init
$H check     # "configuration OK … off-site: NOT configured"
```

### **G3:** the owner is present and approves initialization

---

## D. Initialization (step 5) and application start (step 6)

### D-1 to D-5

Follow [INITIALIZATION.md](INITIALIZATION.md) §4:
- dry run;
- confirmed `all`;
- `health`;
- first protected backup and verify;
- marker.

**Expect:**
- 3 seed coupons removed;
- 10 migrations;
- 0 coupons;
- `HEALTHY`;
- every object owned by `tenq_app`.

### D-6 Start the application (Caddy stays stopped)

```sh
$DC up -d --no-deps app && $DC ps                    # app healthy within about 90 s
tenq-operator health                                  # HEALTHY; role tenq_app; tls true; 0 pending
pg_admin -d tenq -Atc "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE datname='tenq' AND client_addr IS NOT NULL"   # tenq_app
```

**Stop if:**
- the app is unhealthy;
- the gate refuses;
- a new migration appeared;
- any connection is not from `tenq_app`.

---

## E. Public HTTPS behind the pre-launch gate (sequence steps 1–3)

Follow [PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md).

| Step | Action |
|---|---|
| E-1 | Check: `test -s $TENQ/deploy/env/caddy.env`, `grep -c '^TENQ_SITE_MODE=public' $TENQ/deploy/.env 2>/dev/null` (must not print 1), and `$DC config --quiet`. |
| E-2 **(G-DNS)** | `$DC up -d --no-deps caddy`. The owner then sets the DNS A records (TTL 300). |
| E-3 | Publicly trusted certificate for all four names (§3, step 2). |
| E-4 | Restriction verified from outside: 401 without credentials, the callback and liveness open, `noindex` (§3, step 3). |

---

## F. Super Admin bootstrap (step 7) — owner present, through the gate

### F-1

Follow [SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §2. **Complete it before any sandbox order.** If the wrong person or mailbox was used, see §4.

### **G4:** the owner approves the integrations

---

## G. Integrations, security and operations

| Step | Action |
|---|---|
| G-1 | PayU sandbox reachability and an end-to-end sandbox payment through the gate ([PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md), step 4) |
| G-2 | E-mail: a password reset and a notification reach an owner mailbox; SPF/DKIM pass in the headers |
| G-3 | Vimeo: embed privacy allow-list `10qchallenge.in`; play one video in the classroom |
| G-4 | Exposure check from outside: `nmap -Pn -p 1-65535 <VPS IP>` shows only 22, 80, 443; `/api/internal/*` and `/api/health/ready` are not 200; the security headers are present; there is no `Server` header |
| G-5 | Post-bootstrap backup and **isolated** restore rehearsal (step 9): `$H backup --protect --label post-bootstrap`, `$H verify`, then [RESTORE_GUIDE.md](RESTORE_GUIDE.md) §3. Expect state `consistent`, `RESTORED_FROM_BACKUP_*` in the copy, and owner `tenq_app`. Drop the copy afterwards. |
| G-6 | Off-site copy (blocker B-8): set `TENQ_OFFSITE_CMD`, run `$H daily`, then list the remote and compare checksums |
| G-7 | Schedules: `install -m 0644 deploy/backup/cron.example /etc/cron.d/tenq-backup`, then [SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) §3 (`/etc/cron.d/tenq-jobs`). Expect each job `rc=0` and `check rc=0`. |
| G-8 | Hygiene: disk alert at 70 %; external uptime monitor on `/api/health/live`; alert routing ([SCHEDULED_JOBS.md](SCHEDULED_JOBS.md) §4); a monthly restore drill; keep the previous `release-*` images |

### **G5:** the owner approves production acceptance

---

## H. Production acceptance (through the gate)

| Step | Action |
|---|---|
| H-1 | Configuration audit. Inventory §K; `$DC config --quiet`; `docker inspect tenq-app-1 --format '{{.Config.User}}'`; `$DC exec -T app sh -c 'test -z "$SETUP_ADMIN_SECRET" && echo unset'`; exactly one `app` container. |
| H-2 | Functional smoke test, owner in the browser: public pages and the approved catalogue; an owner-held acceptance student (the weak or blocklisted password is refused); login, logout and CSRF forms; classroom video and PDF; a doubt and a note; the admin modules. |
| H-3 | Retired credential (step 8): `tenq-operator health` shows `usersWithoutPublicId` 0 and the expected user count. Every admin password was set by its holder through the reset link. |
| H-4 | Backup evidence: the G-5 results are recorded. |
| H-5 **(G7)** | Controlled live payment after explicit written authorization ([PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md), step 5). |
| H-6 | Launch coupons: only the owner-approved definitions (O-8), through the admin UI. Otherwise 0. |
| H-7 **(G8)** | The owner signs the acceptance record. |

---

## I. Public launch (step 11)

| Step | Action |
|---|---|
| I-1 **(G9)** | Separately authorized public launch: `TENQ_SITE_MODE=public` and recreate Caddy ([PRELAUNCH_HTTPS_PAYU.md](PRELAUNCH_HTTPS_PAYU.md), step 7). |
| I-2 | Hypercare, 72 hours. Twice a day: `$DC ps`, `tenq-operator health`, `$H health`, `journalctl -t tenq-jobs -t tenq-backup -p err --since -12h`, and the e-mail and payment dashboards. Confirm the daily off-site copy. Rollback triggers: [ROLLBACK.md](ROLLBACK.md) §2. |
| I-3 | After hypercare: review the CSP report-only findings (enforcing is a separate change); raise the DNS TTL; run the first monthly restore drill; close the log with the owner's signature. |
