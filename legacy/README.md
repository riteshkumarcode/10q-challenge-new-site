# Retired deployment configuration (Phase 4.2)

Nothing in this folder is deployable. It is kept as a record only.

| Archived file | Former location | Why it was retired |
|---|---|---|
| `dotnet-sqlserver/docker-compose.legacy.yml.ARCHIVED` | `docker-compose.yml` (root) | Legacy .NET API and SQL Server architecture; not the live application. It hard-coded credentials, which are **redacted** in this copy. Treat the original values as exposed. |
| `frontend-node20/Dockerfile.ARCHIVED` | `frontend/Dockerfile` | Uses Node 20, which has no `node:sqlite`. Its frontend-only build context also omits the migrations. |

The active deployment files are `Dockerfile`, `.dockerignore` and `deploy/`.
