# Test report — simplified Excel import and Chapter Library

Date: 2026-12-23. Branch `feature/ts-excel-chapter-library`.

All tests ran in throw-away temporary stores or in fresh isolated HTTP environments (`D:\10q_ts_env50` and `D:\10q_ts_env51`, synthetic accounts). Nothing ran against production.

## Build and types

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `next build` (production) | success |

## Offline suites (real modules, temporary DATA_STORE_DIR)

| Suite | Result |
|---|---|
| test-ts-excel-library-offline (new) | 22 / 22 |
| test-ts-final-offline (updated for the new format) | 18 / 18 |
| test-ts-engine | 13 / 13 |
| test-ts-marking | 20 / 20 |
| test-ts-categories | 8 / 8 |
| test-question-test-series-relationship | 20 / 20 |
| test-ts-series-update-input | 6 / 6 |

The new offline suite covers:

- **Chapter Library CRUD:** duplicate refusal by case, spaces or "&"; the same name allowed for another exam or subject; same-named topics under different chapters; archive and restore; delete protection.
- **Matching:** existing, new and archived chapters and topics; subject-level rows; a topic without a chapter.
- **Row validation:** MCQ, NUMERICAL and MSQ rules; HTTPS images; Unicode, LaTeX and HTML kept; the retired section column; ignored marks columns; the subject-to-course rule.
- **Commit:** questions with a null chapter; new chapters created exactly once; reuse in a second series with no copy; repeat-file 409; duplicates within the series.
- **Atomicity:** fault injection after each of the 4 steps × 3 targets, with every store compared before and after.
- **Permission:** no library-create permission → 403, nothing written.
- **Live migrated test:** confirmation required.
- **Exam rules:** BITSAT bonus rules and streams, JEE Main Section A / B from the type with +4 / −1 from the configuration, VITEEE MCQ only.
- **Templates:** all three templates read back.
- **Scale:** a 2000-row import in one commit (about 7 s).
- **History:** historical records untouched.

## HTTP suites (fresh isolated environment env51, port 3051)

The environment was prepared with `prepare-http-suite-env.js`. The legacy backfill was run on that isolated copy only (`--without-database`), so the environment has a published migrated test, as production does.

| Suite | Result |
|---|---|
| test-ts-final-http (updated) | 15 / 15 |
| test-ts-excel-library-http (new) | 13 / 13, 0 skipped |

**test-ts-final-http** covers the wizard, a full BITSAT mock with bonus, JEE and VITEEE full mocks, CBT attempts with server scoring, the catalogue, and a regression check that no pre-existing record changed.

**test-ts-excel-library-http** covers:

- **Security:** 401 for anonymous users; 403 for students and faculty; forged CSRF → 403.
- **Templates:** all three exams.
- **Library API:** CRUD and filters.
- **Imports:** subject-only, chapter, and chapter + topic rows, with existing and new entries; usage counts; the series question view.
- **Duplicates:** within a series, and across series with chapter reuse.
- **Validation:** refused rows with nothing written, and the error report.
- **JEE Main:** draft full mock.
- **VITEEE:** MCQ only, plus the BITSAT stream rule.
- **Large file:** 2000 rows over HTTP (preview about 0.2 s, commit about 7.6 s, 485 KB).
- **Live migrated test:** 409 `CONFIRM_LIVE_TEST`, then the confirmed import.
- **Question Bank:** subject-level question allowed; topic without a chapter refused.
- **Admin pages:** they load.
- **Regression:** attempts and pre-existing questions unchanged.

On a reused environment (env50), test-ts-final-http H10 fails because an earlier run had already granted the course to that student. The same suite passes 15 / 15 on a fresh environment.

## UI check (headless Chrome, logged-in admin, env51)

These pages loaded with no console errors and were inspected by screenshot:

- Chapter Library
- Imports (5 steps)
- Series question view
- Series workspace
- Question Bank

A sample CSV was uploaded through the real file input. The preview showed:

- Summary tiles, problem filters and the error-report button.
- The duplicate report.
- By-subject, by-chapter and by-topic tables with NEW badges.
- The list of library entries to be added.
- The full-mock pattern check.
- Hindi and LaTeX rendered correctly.

The confirm step stays hidden while invalid rows exist.

## Not covered

- No test uses a real administrator account with partial permissions (for example, a role without CHAPTERS create). That path was tested at the module level (403) only.
- The JEE marking assertion over HTTP is lenient when the marking-scheme list is not returned. The strict check is in the offline suite (X3).
- A process crash between commit steps (see the limitation in the design note).

Production readiness is not claimed. This needs a review, an approved merge, and a deployment verification run.
