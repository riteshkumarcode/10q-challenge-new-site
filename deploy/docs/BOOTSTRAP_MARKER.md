# 10Q Challenge — Bootstrap Marker and Closure Records

**Purpose.** These files sit next to the login database (`/data/database/`). They decide whether **first-time** owner creation (`owner-create` without `--recovery`) is still possible.

**Who reads them:** both `scripts/lib/bootstrap-marker.js` (tools) and `frontend/lib/auth/bootstrap-state.ts` (application).

## Files

| File | Written by | Meaning |
|---|---|---|
| `BOOTSTRAP_COMPLETED.json` (the marker) | `owner-assign` on the **first** offline Super Admin assignment | Bootstrap completed. Records `userId`, `publicId`, the audit row id, the operator and the time. **Never rewritten.** |
| `BOOTSTRAP_RECOVERY_<ts>.json` | `owner-assign` when a marker already exists (recovery or post-replacement assignment) | A later Super Admin assignment; the marker stays as history |
| `RESTORED_FROM_BACKUP_<id>.json` | Every restore (isolated or in place) | The data came from a backup. **Closes first-time bootstrap permanently.** |
| `BOOTSTRAP_REPLACEMENT_<ts>.json` (Phase 4.6) | `owner-replace` | The owner was replaced before launch; it records both accounts and the approval references. **Closes first-time bootstrap.** |

**Format.** Every file is JSON, mode 0600, created exclusively (never overwritten), and contains no e-mail address, password or token.

## Rules

- **Closure.** Bootstrap is closed when any one of `BOOTSTRAP_COMPLETED.json`, `RESTORED_FROM_BACKUP_*.json` or `BOOTSTRAP_REPLACEMENT_*.json` exists. After that:
  - `owner-create` refuses;
  - `owner-create --recovery --incident <ref>` is the only way to create an owner account ([SUPER_ADMIN_BOOTSTRAP.md](SUPER_ADMIN_BOOTSTRAP.md) §5).
- **`--recovery` needs closure.** `--recovery` is refused while bootstrap is **not** closed. There is no "recovery" before a first bootstrap.
- **Backups.** The marker and all records are captured in every backup (component `bootstrap`, identity group).
- **Marker state.** The manifest records the marker state against the same login-database snapshot:

  | State | Meaning |
  |---|---|
  | `absent` | no marker |
  | `absent-admins` | no marker, but administrators exist |
  | `consistent` | the marker matches the database |
  | `corrupt` | the marker cannot be read |
  | `inconsistent` | the marker does not match the database |

  A restore re-checks this state. A corrupt or inconsistent marker is refused unless `--accept-bootstrap-marker-issue <backupId>` is given.
- **Replacement keeps the marker consistent.** After a pre-launch replacement, the marker still names the old (now deactivated) account and stays `consistent` (tested). The replacement record explains the change.

## Inspect (read-only)

```sh
docker run --rm -v tenq_app_data:/data:ro node:24-bookworm-slim ls -l /data/database
tenq-operator health        # authStore.bootstrapMarker, activeSuperAdmins
```

## Never

- Delete, edit or move a marker or record to "reopen" bootstrap. Use the recovery procedure.
- Copy one data directory's marker into another.
- Restore a backup into the live volume **before** the first bootstrap. It closes bootstrap. Rehearse restores into a separate volume.
