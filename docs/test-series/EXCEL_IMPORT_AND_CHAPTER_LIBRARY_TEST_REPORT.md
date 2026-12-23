# Test report — simplified Excel import and Chapter Library

Date: 2026-12-23. Branch `feature/ts-excel-chapter-library`. This report covers three rounds:

- the first implementation (715d38e);
- the import review (95b8b6e: journal, duplicates, permissions);
- the release-candidate review (this commit): browser QA, visibility of unfinished imports, the per-import lease, and a full regression on new environments.

All tests ran in throw-away temporary stores or in isolated HTTP environments with synthetic accounts. Nothing ran against production. Only one server ran at a time.

- **Final regression:**
  - `D:\10q_ts_env54`, port 3054: new, legacy-backfilled.
  - `D:\10q_ts_env55`, port 3055: new, question-series-migrated, for the Question Bank and platform suites.
- **Browser QA:** the existing `D:\10q_ts_env52`, port 3052. Its screenshots are in `D:\10q_ts_env52\ui-qa\`, outside the repository.

## Build and types

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `next build` (production) | success |

## Offline suites (real modules, temporary DATA_STORE_DIR)

| Suite | Result |
|---|---|
| test-ts-excel-library-offline | 27 / 27 |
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
- **C4d, concurrency with real processes.** All four cases use separate node processes against the same data:
  - While a rollback in process A holds the import's lease, recovery and rollback in process B return "busy" and change nothing. A then completes.
  - Two recoveries started at the same moment in two processes: exactly one does the rollback, and the other finds nothing to do.
  - A commit paused in another live process is left alone by recovery and then commits.
  - A commit stalled beyond its lease (1 s in the test) is taken over and rolled back by recovery. When it wakes it returns 409 and never commits.
- **C4e, visibility.** While an import is unfinished (process killed after writing its draft test):
  - its questions are absent from the visible reader and the Question Bank list;
  - its chapter is absent from the Chapter Library;
  - publishing the draft is refused, and its questions cannot be placed in another test;
  - paper snapshots skip them;
  - a student attempt started from a snapshot that lists them contains only the committed question.

  After recovery the stores are as before, and committed imports are listed.
- **C6 (live test) now also verifies** that a crashed import never reaches the live mirrored test: the test keeps its last good state.
- **C6b, duplicate consistency:** the module functions behind the routes (manual create, manual edit, bulk import and Excel analysis) all refuse a duplicate in the same series and allow it in another.
- **Exam rules, templates, scale (2000 rows) and history.**

## HTTP suites (final regression, new environments)

| Suite | Environment | Result |
|---|---|---|
| test-ts-final-http | env54 | 15 / 15 |
| test-ts-excel-library-http | env54 | 17 / 17, 0 skipped |
| test-ts-import-restart-recovery (crash, restart, verify) | env54 | PASS |
| test-question-series-http (Question Bank ↔ series) | env55 | 14 / 14 |
| test-question-management-feature03 (Question Bank manual workflow) | env55 | 21 / 21 |
| test-test-series-question-linker (Question Bank linking) | env55 | 37 / 37 |
| test-ts-platform-http | env55 | 17 / 17 |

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
- **X17, an unfinished import against the running server.** A second process starts an import into the live series and pauses after writing its questions and a new chapter and topic. While it is paused:
  - none of these returns it: `/api/admin/questions`, `/api/admin/chapters`, `/api/admin/topics`, the Chapter Library, both series question views, `/api/chapters`, `/api/topics`;
  - the student test page keeps its count (6);
  - the live test does not list the questions;
  - the history view, which runs recovery, shows it `PENDING` and leaves it untouched.

  After it commits, all of the above list it, and the student page shows 8 questions for new attempts.

**Restart recovery** (`scripts/test-ts-import-restart-recovery.js`):

1. With the env54 server stopped (final regression; also passed earlier on env52), an import was started in a separate process against the environment's data and killed after the questions were written and linked to the series. This left a `PENDING` record, 2 questions, 1 chapter and 1 topic.
2. On the next server start, the log showed:
   `[import-recovery] … rolled back (2 questions, 1 chapters, 1 topics, tests -)`
3. The verify phase confirmed:
   - questions, chapters, topics, tests and series lists are identical to before the crash;
   - the journal record is `ROLLED_BACK` with the reason "recovery at server start …";
   - the admin import history shows it.

## Browser QA (headless Chrome over CDP, logged-in super admin, env52)

Each page was captured at desktop (1440 px) and phone (390 px) width. The script recorded console errors, horizontal page overflow, Devanagari text and rendered KaTeX nodes. All pages had **0 console errors**, and after the fixes below **no page overflows horizontally at 390 px**.

| Area | Result |
|---|---|
| Import history: all statuses | "Imported", "Not imported (rolled back)", "Rollback incomplete — check" and "In progress" all shown, with reasons as text. The in-progress state was a real import paused in another process. "Rollback incomplete" was **staged** by changing the crashed import's draft test to Archived in the isolated store. |
| Chapter Library | List, filters and add form load. Phone: the Source column moves under the chapter name. |
| Permission notice | **Simulated:** no real role can trigger it, so the real preview response was intercepted and `canCreateLibrary` set to false. The red notice shows, the box reads "Not yet in the Chapter Library (your role cannot add them)", and the confirm step stays hidden. |
| Preview and validation report | Summary tiles, problem filters, error report, duplicate report (in file and already in the series), by-subject / chapter / topic tables, NEW badges, pattern check. |
| Hindi, Unicode, LaTeX | Hindi topic and question text render in the preview, series view and Question Bank. Unicode symbols are correct. LaTeX renders with KaTeX in the Question Bank and, after the fix, in the import preview. |
| Unfinished-import visibility in the UI | While an import was paused in another process, its marker text was absent from the series question view, the Question Bank page and the Chapter Library. After the commit it appeared. |

**Defects found by the browser review and fixed in this commit:**

1. **Phone, preview error table.** The "What to fix" column was off-screen and rows became very tall, so only 2 of 6 problems were visible. Phones now get one entry per problem with the full fix text.
2. **Phone, pattern-check table.** Its 420 px minimum width made the whole page scroll sideways (466 px on a 390 px screen); the minimum was removed.
3. **Phone, import history.** Status, test and author were off-screen. Phones now get one card per import.
4. **Rollback reasons were only a hover tooltip,** unreadable on touch screens. They are now shown as text on every device.
5. **History said "Bank only" for imports that never committed.** It now shows "—".
6. **The permission notice contradicted the info box above it** ("Added … when you confirm"). The box now says the entries are not yet in the library.
7. **Chapter Library on phones** hid the counts and actions off to the side. The Source column folds under the name.
8. **LaTeX showed as raw source in the import preview.**
   - The preview now typesets only the math segments with KaTeX (`trust: false`) and shows everything else as plain text.
   - HTML in an uploaded file is displayed, never executed.
   - The Question Bank's renderer was **not** reused, because it injects unsanitised HTML.
9. **A pending import's chapter and topic appeared in the master chapter and topic lists** (found by the in-progress UI check). These are now filtered as described in the design note.

## Not covered

- **No restricted role exists.** No built-in role has Test Series access without Chapter / Topic create. That refusal was tested at module level (C5), and its UI was viewed only through a simulated response.
- **Multiple hosts sharing one data directory** (not supported; see the design note). Multiple processes on one host are covered (C4d, X17).
- **Power loss during a single file write** (atomic rename; not tested on hardware).
- **`test-question-master.js`** was not run: its harness was not confirmed to be isolated from the repository data.
- **Lenient JEE marking assertion over HTTP.** When the marking-scheme list is not returned, the HTTP check is lenient; the strict check is offline.

Production readiness is not claimed. This needs a review, an approved merge, and a deployment verification run.
