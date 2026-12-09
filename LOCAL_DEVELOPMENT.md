# Local development: starting the application

The application has **one supported entry point: `node server.js` from the repository root.**

The server finds its data relative to `DATA_STORE_DIR`. When that is not set, it uses the current working directory. That is why the working directory matters:

| Store | Path used |
|---|---|
| Login database (SQLite) | `<base>/database/10q_auth_dev.db` |
| Commerce database (PGlite) | `<base>/database/pg_commerce_dev/` |
| Content database (PGlite) | `<CONTENT_DATA_STORE_DIR or base>/database/pg_content_dev/` |
| JSON stores (courses, exams, questions…) | `DATA_STORE_DIR` first (`<dir>/<store>.json`, `<dir>/data/<store>.json`), then `<cwd>/data/`, `<cwd>/frontend/data/` |
| Recycle bin | `<DATA_STORE_DIR>/recycle-bin`, else `<cwd>/database/recycle-bin` (refused in production without `DATA_STORE_DIR`) |

`<base>` is `DATA_STORE_DIR` when set, otherwise the current working directory.

## Standard local start (development)

From the repository root, with `DATA_STORE_DIR` **unset**:

```bash
# bash / Git Bash
cd "<repository root>"
NODE_ENV=development node server.js
```

```powershell
# PowerShell
Set-Location "<repository root>"
Remove-Item Env:DATA_STORE_DIR -ErrorAction SilentlyContinue
$env:NODE_ENV = "development"; node server.js
```

This uses the authoritative development login database, `<repository root>/database/10q_auth_dev.db`.

To serve a production build locally, run `npm run build` at the root, then `node server.js` without `NODE_ENV=development`.

## Explicit `DATA_STORE_DIR`

Set `DATA_STORE_DIR` only to a **dedicated data directory** laid out like production: `<dir>/database/…`, plus `<dir>/data/…` or `<dir>/<store>.json`. Use an absolute path.

```bash
DATA_STORE_DIR=/absolute/path/to/10q-data NODE_ENV=development node server.js
```

- **Production:** `DATA_STORE_DIR` is mandatory, and the server refuses to start its databases without it. It must be outside the deployment folder.
- **Do not set it to the repository root.** That is *not* the same as leaving it unset. The recycle bin moves to `<repo>/recycle-bin`, and JSON stores gain extra mirror files at the repository root.

## Never start from `frontend/`

Starting from `frontend/` with `DATA_STORE_DIR` unset (`npm run dev`, `npm start`, `npx next dev`) would resolve `frontend/database/10q_auth_dev.db`. That is a **quarantined** login database (see `frontend/lib/identity/identity-policy.json`).

Two guards prevent this:

1. `npm run dev` / `npm start` in `frontend/` run `scripts/check-local-startup.js` first. It refuses to start, with these instructions.
2. Any other way of starting there (such as `npx next dev`) is refused at the first database access, by `frontend/lib/db-quarantine.ts` (`QuarantinedDatabaseError`).

Do not delete, move or "fix" the quarantined file; it is preserved as evidence.

## Building

Always build with `npm run build` at the repository root, or `npm run build` in `frontend/`. Both run `sync-build.js`, which removes any database files from the standalone build output and fails the build if any remain.

A bare `npx next build` skips that step. On Windows, Next.js's own trace exclusions do not apply (a Next.js path-handling limitation), so such a build can contain database copies.

## Test credentials

Test and verification scripts contain **no passwords**. They read generated credentials through `scripts/lib/test-credentials.js`, from one of:

- `TEST_<ACCOUNT>_PASSWORD` environment variables (for example `TEST_ADMIN_PASSWORD`, `TEST_DESIGNATED_STUDENT_PASSWORD`);
- the git-ignored `isolated_acceptance_env/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json`, written by the isolated-environment scripts.

When neither is available they stop with an explanation. Test identities are synthetic (`@10qacceptance.local`) or owner-designated test identities. The real administrator mailbox is refused as a test identity.
