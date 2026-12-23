# Test report — simplified Excel import and Chapter Library

Date: 2026-12-23. Branch `feature/ts-excel-chapter-library`. This report covers the first implementation (715d38e) and the final review: published-test protection, duplicate consistency, permissions and crash recovery.

All tests ran in throw-away temporary stores or in fresh isolated HTTP environments with synthetic accounts:

- `D:\10q_ts_env52`, port 3052: prepared and legacy-backfilled for this review.
- `D:\10q_ts_env53`, port 3053: prepared and question-series-migrated, for the Question Bank suites.

Nothing ran against production. Only one server ran at a time.

## Build and types

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `next build` (production) | success |

## Offline suites (real modules, temporary DATA_STORE_DIR)

| Suite | Result |
|---|---|
| test-ts-excel-library-offline | 25 / 25 |
| test-ts-final-offline | 18 / 18 |
| test-ts-engine | 13 / 13 |
| test-ts-marking | 20 / 20 |
| test-ts-categories | 8 / 8 |
| test-question-test-series-relationship | 20 / 20 |
| test-ts-series-update-input | 6 / 6 |
| test-ts-upgrade-ids | 13 / 13 |
| test-ts-upgrade-entitlements | 16 / 16 |

The Excel / library offline suite covers:

- **Chapter Library CRUD:** duplicate refusal by case, spaces or "&"; the same name allowed for another exam or subject; archive and restore; delete protection.
- **Matching:** existing, new and archived chapters and topics; subject-level rows; a topic without a chapter.
- **Row validation:** MCQ, NUMERICAL and MSQ; HTTPS images; Unicode, LaTeX and HTML kept; the retired section column; the subject-to-course rule.
- **Commit:** null chapters; new chapters created exactly once; reuse in a second series with no copy; repeat-file 409.
- **C4, application exception:** an injected failure after each of the 4 steps (journal, library, questions, test) × 3 targets (bank, new test, existing draft test). Every data store is unchanged and exactly one `ROLLED_BACK` journal record is kept. A retry then commits once.
- **C4b, process termination:** a separate node process is killed (`process.exit(137)`) after each step. A `PENDING` record and partial data are verified, then recovery restores every store. A second recovery does nothing, and a rollback of a rolled-back import does nothing. The next import recovers the crashed one automatically and imports exactly one copy.
- **C4c, interrupted rollback:** a half-done rollback completes on the next recovery. A `COMMITTED` import is never rolled back.
- **C5, permission:** no Chapter / Topic create permission gives 403 `LIBRARY_PERMISSION_REQUIRED`. The message names the entries and permissions, and nothing is written (no journal record either). A file using only existing chapters and topics still imports.
- **C6, published migrated test:** confirmation is required. A failure, and separately a real process kill, after the questions reached the live mirrored test are rolled back completely. The live test's question list is restored, and its published snapshot holds exactly the original questions. Then a confirmed import adds the question for new attempts. Throughout, attempts with and without their own snapshot, in progress and completed, stay byte-identical, as do the question records they use. The series version advances, and the archived version 1 keeps the original list with frozen snapshots.
- **C6b, duplicate consistency:** the module functions behind the routes (manual create, manual edit, bulk import and Excel analysis) all refuse a duplicate in the same series and allow it in another.
- **Exam rules, templates, scale (2000 rows) and history.**

## HTTP suites

| Suite | Environment | Result |
|---|---|---|
| test-ts-final-http | env52 | 15 / 15 |
| test-ts-excel-library-http | env52 | 16 / 16, 0 skipped |
| test-ts-import-restart-recovery (crash, restart, verify) | env52 | PASS |
| test-ts-platform-http | env53 | 17 / 17 |
| test-question-series-http (Question Bank ↔ series) | env53 | 14 / 14 |
| test-question-management-feature03 (Question Bank manual workflow) | env53 | 21 / 21 |
| test-test-series-question-linker (Question Bank linking) | env53 | 37 / 37 |

**test-ts-excel-library-http** covers:

- **X01, security:** 401 anonymous; 403 student and faculty; forged CSRF → 403.
- **X02, templates:** BITSAT, JEE Main and VITEEE.
- **X03, library API:** CRUD and filters.
- **X04, imports:** subject-only, chapter and chapter + topic rows, with existing and new entries.
- **X05, duplicates:** within a series, and across series.
- **X06, validation.**
- **X07, JEE Main:** MCQ → Section A, NUMERICAL → Section B, +4 / −1.
- **X08, VITEEE:** MCQ only.
- **X09, large file:** 2000 rows (commit about 6.5 s).
- **X10, published migrated test, with real student attempts:**
  - Before the import, one attempt is in progress with an answer saved, and one is submitted.
  - A commit without confirmation returns 409 and writes nothing; the confirmed import then succeeds.
  - Both attempt records are byte-identical afterwards, and all other attempts are unchanged.
  - The in-progress attempt still serves the original questions, and the submitted result is unchanged.
  - A new attempt gets the new question.
  - The in-progress attempt is then submitted and scored on its original question count.
- **X11, Question Bank:** a subject-level question is allowed; a topic without a chapter is refused.
- **X12, admin pages load.**
- **X13, regression:** pre-existing attempts, series and questions unchanged.
- **X14, duplicate rule over every route:**
  - `POST /api/admin/questions` refuses a duplicate in the same series (400, naming the existing question), even with different case, spaces, answer and difficulty.
  - `PUT /api/admin/questions/{id}` refuses an edit into a duplicate.
  - `POST /api/admin/questions/import` refuses it (422) and writes nothing.
  - The same question is accepted in another series, manually and in bulk.
- **X15, real administrator roles** (created through `POST /api/admin/roles`):
  - An Academic Manager previews (`canCreateLibrary: true`) and commits an import that creates a new chapter and topic.
  - Content Manager, Student Support and Finance Manager get 403 on preview, commit, history and Chapter Library create, and nothing is written.
- **X16, import history:** every record has a status, the suite's imports are `COMMITTED` with an `importId`, and nothing is `PENDING`.

**Restart recovery** (`scripts/test-ts-import-restart-recovery.js`):

1. With the env52 server stopped, an import was started in a separate process against the environment's data and killed after the questions were written and linked to the series. This left a `PENDING` record, 2 questions, 1 chapter and 1 topic.
2. On the next server start, the log showed:
   `[import-recovery] … rolled back (2 questions, 1 chapters, 1 topics, tests -)`
3. The verify phase confirmed:
   - questions, chapters, topics, tests and series lists are identical to before the crash;
   - the journal record is `ROLLED_BACK` with the reason "recovery at server start …";
   - the admin import history shows it.

## UI check

The first implementation's pages were checked earlier in headless Chrome (env51): Chapter Library, the 5-step import, the series question view, the series workspace and the Question Bank. There were no console errors, and an upload through the real file input showed the full preview.

Two UI additions from this review were type-checked and built but **not viewed in a browser**:

- the history "Status" column;
- the "you cannot create library entries" notice.

The notice cannot appear for any built-in role.

## Not covered

- **No restricted role exists.** No built-in role has Test Series access without Chapter / Topic create, so that refusal was tested at module level (C5) and not with a real account. The real roles were tested over HTTP (X15).
- **Multiple application instances** writing the same data directory (not supported; see the design note).
- **Power loss during a single file write.** This relies on the atomic rename and was not tested on hardware.
- **Lenient JEE marking assertion over HTTP.** When the marking-scheme list is not returned, the HTTP check is lenient; the strict check is offline.
- **`test-question-master.js`** was not run: its harness was not confirmed to be isolated from the repository data.

Production readiness is not claimed. This needs a review, an approved merge, and a deployment verification run.
