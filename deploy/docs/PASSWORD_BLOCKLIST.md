# 10Q Challenge — Banned-Password File (Password Blocklist)

## Purpose and behaviour

**What it is.** A private file of **SHA-256 digests only**, in the format `10q-password-blocklist/1`. It never contains a plaintext password.

**What the application does with it:**
- It refuses any new password whose digest is listed: registration, reset and change all get the generic "not allowed" message.
- After a successful hash comparison at login, it blocks a listed credential.
- The file always includes the retired shared credentials (`RETIRED_PASSWORD_SHA256` in `scripts/assign-admin-role.js`).

**Production gate.** `PASSWORD_BLOCKLIST_FILE` is **required** in production:
- the startup gate refuses to start without it (exit 78);
- an unreadable file makes every password-setting path return 503.

## Location

| Context | Path |
|---|---|
| Host | `/srv/tenq-config/password-blocklist.json`: uid 1001, mode 0600, **outside** the release checkout (the tool refuses a path inside it) |
| `app` container | Mounted read-only at `/run/tenq-config/password-blocklist.json` (compose) |
| Operator container | Mounted read-only for the app-class commands |

## Create it once, BEFORE the stack is created (runbook B-7)

**Ordering matters.** If the file does not exist when `docker compose up --no-start` runs:
- Docker Desktop, and older engines with short volume syntax, create an **empty directory** at that path. Every later step then fails.
- The production compose file uses `create_host_path: false`. On Linux Docker Engine, compose then **refuses** to create the container instead.
- The operator wrapper refuses a directory in place of the file.

Create the directory and file:

```sh
install -d -o 1001 -g 1001 -m 0700 /srv/tenq-config
tenq-operator password-blocklist --out /run/tenq-config/password-blocklist.json
tenq-operator password-blocklist --verify /run/tenq-config/password-blocklist.json
stat -c '%a %u %n' /srv/tenq-config/password-blocklist.json        # 600 1001
```

The tool runs with `--network none` and prints counts and the path only. It **refuses to overwrite** an existing file.

**Optional:** add the owner's own list of known-compromised password digests with `--extra-hashes <file with one SHA-256 hex per line>`. Prepare that file offline; it never contains plaintext.

## Verify

| Command | Expected result |
|---|---|
| `tenq-operator password-policy` | `"result": "OK"`, the digest count, `retiredIncluded: true` |
| `tenq-operator health` | `passwordBlocklist` OK |
| `tenq-operator init preflight …` | "blocklist valid with the retired digests" |

## Replace or extend

1. Create a new file next to the old one, for example `password-blocklist.new.json`.
2. Verify it.
3. Stop the app.
4. Move the old file aside, then rename the new file into place.
5. Run `$DC up -d app`.
6. Run `tenq-operator password-policy`.

## Never

- Open, print, copy or e-mail the digests.
- Put the file inside the repository or the data volume.
- Run the app without it.
