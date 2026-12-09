# 10Q Challenge — Public HTTPS, Pre-Launch Access Gate and PayU Sequence (Phase 4.6)

This document resolves blocker **B-9** (no HTTPS before DNS). It **replaces** the Phase 4.5 "pre-DNS" method (E-4: `tls internal` plus a hosts-file override plus a locally trusted root). That method is **not used**:
- PayU redirects the payer's browser to the URL compiled into the build, `https://10qchallenge.in/api/payment/payu-callback`;
- only a publicly resolvable name with a **publicly trusted** certificate is a valid PayU endpoint;
- an internal certificate or a hosts-file entry is never a substitute.

## 1. The sequence (each step has its own approval)

| # | Step | Gate | Who |
|---|---|---|---|
| 1 | DNS points to the VPS | **G-DNS**: owner approves the DNS change | Owner at the DNS host |
| 2 | Publicly trusted HTTPS is provisioned | (automatic, verified) | Caddy (ACME), operator verifies |
| 3 | The application stays restricted from the public | Default `TENQ_SITE_MODE=prelaunch` | Operator verifies from outside |
| 4 | PayU callback reachability is tested | — | Operator (sandbox) |
| 5 | A controlled live payment, after **explicit** authorization | **G7**: owner, written | Owner pays, operator reconciles |
| 6 | Production acceptance is completed | **G8**: owner signs | Owner + operator |
| 7 | Public launch is authorized **separately** | **G9**: owner, written | Operator switches the mode |

Nothing in this repository changes DNS, performs a payment or opens the site. Each of those is an owner action at the step above.

## 2. How the restriction works (`deploy/caddy/gate-*.caddy`)

`deploy/Caddyfile` imports `/etc/caddy/gate.caddy` into the canonical site. Compose mounts `deploy/caddy/gate-${TENQ_SITE_MODE:-prelaunch}.caddy` there.

**`prelaunch` (default; nothing to set):**
- Every request needs HTTP Basic credentials (`TENQ_PRELAUNCH_USER` / `TENQ_PRELAUNCH_PASSWORD_HASH` in `deploy/env/caddy.env`, 0600), **except**:
  - `/api/payment/payu-callback`: PayU's signed browser POST. The application verifies the hash **and** re-verifies server-to-server before settling.
  - `/api/health/live`: external uptime monitoring.
- `X-Robots-Tag: noindex, nofollow, noarchive` is sent on every response.
- **Fail closed.** If the credentials are missing, the deliberately invalid default hash makes Caddy **refuse to start**. The site never opens silently (verified with `caddy validate`).

**`public`:** no gate and no `X-Robots-Tag`. It is selected only by `TENQ_SITE_MODE=public` in `deploy/.env` at step 7.

**An unknown mode** (a typo) has no matching file, so the Caddy container is not created and no file is created in its place (verified in the Phase 4.6 stack test).

**Verified with a functional Caddy test** (synthetic credentials, stub upstream):

| Path | No credentials | Valid | Wrong password |
|---|---|---|---|
| `/`, `/student/dashboard`, `/api/checkout/create-order`, `/api/health/ready` | 401 | 200 | 401 |
| `/api/payment/payu-callback` | 200 (passes to the app) | 200 | 200 |
| `/api/payment/payu-callback/x` (sub-path) | 401 | 200 | 401 |
| `/api/health/live` | 200 | 200 | 200 |

In `public` mode every path is open, and there is no robots header.

The production Caddyfile still answers **404** for `/api/internal/*` and `/api/health/ready` from outside, in both modes.

**Credentials** (step 3 preparation, on the VPS):
1. Run `docker run --rm -it caddy:2 caddy hash-password` and type the password at the prompt.
2. Put the hash into `deploy/env/caddy.env` (0600), **single-quoted**: `TENQ_PRELAUNCH_PASSWORD_HASH='$2a$14$...'`. The hash contains `$`, which Docker Compose interpolates in env files; unquoted, the hash is silently corrupted whenever its salt starts with a letter, and nobody can log in (Phase 4.7, B-47-3). An unquoted hash whose salt starts with a digit, `.` or `/` happens to survive (Phase D O-3), so a successful login does **not** prove the quoting is right. Unquoted, Compose also prints the hash text in a `variable is not set` warning on every command (Phase E). Always run this check, which prints `1` and never the hash: `grep -Ec "^TENQ_PRELAUNCH_PASSWORD_HASH='[\$]2[aby][\$][0-9]{2}[\$][./A-Za-z0-9]{53}'\$" deploy/env/caddy.env`. Anything else means: fix the quoting first. After Caddy starts, verify that an unauthenticated request returns **401**, a wrong password returns **401** and the correct one returns **200**. Never paste the password or the hash into a ticket, chat or log.
3. The owner shares the password with the acceptance testers through a password manager only.

## 3. Step details

### Before step 1 (owner decisions)

- **C-13 HSTS.** The Caddyfile sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` from the first HTTPS response, **including during pre-launch**. The owner confirms that no subdomain of `10qchallenge.in` must ever be served over plain HTTP (for example webmail). Otherwise `includeSubDomains` is removed before step 1.
- **Optional ACME contact:** a role mailbox in the Caddyfile global `email`.
- **E-mail DNS** (SPF / DKIM / DMARC, TXT/CNAME) may be added before step 1. It is independent of the `A` records.
- The stack runs through runbook D-6 (app healthy behind Caddy). `caddy.env` exists.

### Step 1 — DNS (owner, G-DNS)

1. At least 24 h before, lower the TTL to 300 s. Snapshot every existing record.
2. Set `A` records (and `AAAA` only if IPv6 is configured and tested) for `10qchallenge.in`, `www.10qchallenge.in`, `10qchallenge.com` and `www.10qchallenge.com` to the VPS IP. Leave the mail records unchanged.

### Step 2 — Publicly trusted HTTPS

**Run:** `$DC logs -f caddy` until a certificate is obtained for all four names.

**Ports:** the ACME HTTP-01 challenge (port 80) and TLS-ALPN (443) are answered by Caddy itself before any route, so the gate does not block issuance. Ports 80 and 443 must be open in `ufw` and at the provider.

**Verify** from an external machine with **no** hosts entry and **no** `-k`:
```sh
echo | openssl s_client -connect 10qchallenge.in:443 -servername 10qchallenge.in 2>/dev/null | openssl x509 -noout -issuer -subject -dates
curl -sI https://10qchallenge.in/api/health/live | head -1                         # HTTP/2 200 (publicly trusted chain)
curl -sI https://www.10qchallenge.com/x?y=1 | grep -i '^location'                 # https://10qchallenge.in/x?y=1
```

**Stop if:** issuance fails. See [ROLLBACK.md](ROLLBACK.md) R-H. **Never** fall back to `tls internal`.

### Step 3 — Restricted from the public

Verify from an external machine:
```sh
curl -s -o /dev/null -w '%{http_code}\n' https://10qchallenge.in/                                 # 401
curl -s -o /dev/null -w '%{http_code}\n' -u "<tester>:<password>" https://10qchallenge.in/          # 200
curl -sI https://10qchallenge.in/api/health/live | grep -i x-robots-tag                            # noindex, nofollow, noarchive
curl -s -o /dev/null -w '%{http_code}\n' https://10qchallenge.in/api/internal/cron/expire-orders   # 404 (or 401: never 200)
```

The owner, the Super Admin bootstrap ([SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md)) and acceptance all work through the gate. The browser keeps the Basic credentials for the session, so PayU's return redirect to the success or failure page works.

**Order: owner first.** Complete the Super Admin bootstrap **before** step 4. A sandbox order is "activity" and disables the pre-launch owner replacement.

### Step 4 — PayU callback reachability (`PAYU_ENV=sandbox`)

1. **Reachability without credentials.** Run:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://10qchallenge.in/api/payment/payu-callback
   ```
   **Expect:** an application response (a redirect or 4xx for the missing or invalid hash). It must **not** be `401` from the gate, and there must be no TLS error.
2. **End-to-end sandbox payment** through the gate, in the tester's browser:
   - checkout of the lowest-priced item;
   - PayU sandbox page;
   - return to `…/api/payment/payu-callback`;
   - the order is `SETTLED` only after the hash check **and** server-to-server verification;
   - enrolment and invoice.
3. Record the sandbox order number. It stays as acceptance data and is never deleted.
4. **Do not configure a separate PayU webhook URL.** The application has none; settlement uses the return URL plus verification.

### Step 5 — Controlled live payment (G7, explicit written authorization)

**Preconditions:**
- the merchant history decision (O-5) and GST (O-12) are recorded;
- the owner authorizes this one live payment in writing.

**Procedure:**
1. The owner types `PAYU_MERCHANT_KEY` / `PAYU_MERCHANT_SALT` into `app.env` (`sudo nano`) and sets `PAYU_ENV=production`.
2. Run `tenq-operator payu-readiness --target production` (exit 0, presence only), then `$DC up -d --no-build app`.
3. The owner buys the lowest-priced approved item with the owner's own card or UPI, **through the gate**.
4. Reconcile in the admin panel against the PayU dashboard: amount, MDR, GST, invoice.
5. Refund if the owner decides.

**Stop if:** there is any mismatch. Set `PAYU_ENV=sandbox` and run `$DC up -d --no-build app` (R-E1).

### Step 6 — Production acceptance (G8)

Run runbook G-1 to G-7 through the gate. The owner signs the acceptance record.

### Step 7 — Public launch (G9, separately authorized)

Only with the owner's written public-launch authorization:
```sh
cd /opt/tenq/app/deploy && umask 022
grep -q '^TENQ_SITE_MODE=' .env 2>/dev/null && sed -i 's/^TENQ_SITE_MODE=.*/TENQ_SITE_MODE=public/' .env || echo 'TENQ_SITE_MODE=public' >> .env
docker compose -f docker-compose.production.yml --project-name tenq up -d --force-recreate caddy
```

**Verify** externally:
- `/` returns 200 without credentials;
- there is no `X-Robots-Tag`;
- the HSTS and security headers are present;
- `/api/internal/*` returns 404.

**Then:**
- raise the DNS TTL after hypercare;
- the owner may remove `caddy.env`, which is no longer needed.

**Reversal:** [ROLLBACK.md](ROLLBACK.md) R-G2.
