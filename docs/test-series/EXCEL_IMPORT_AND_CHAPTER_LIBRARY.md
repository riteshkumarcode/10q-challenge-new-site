# Test Series — simplified Excel import and reusable Chapter Library

Branch `feature/ts-excel-chapter-library` (from b511fce). Not pushed, merged or deployed.

## What changed for administrators

**Workflow** (`/admin/test-series/imports`):

1. Select the test series. Its exam and stream configuration are shown.
2. Download the template.
3. Upload the file.
4. Preview and validate.
5. Confirm.

A file is imported completely or not at all. Invalid rows are never skipped silently: the preview lists every problem, can be filtered by problem type, and has a downloadable error report (CSV). The success report shows the questions created, the new chapters and topics, and links to the series questions, the test and the Chapter Library.

**Excel format:** one worksheet, one question per row.

```
exam, subject, chapter, topic, question, question_type, option_a, option_b, option_c, option_d,
correct_answer, explanation, difficulty, image_url, solution_image_url, is_bonus (BITSAT only)
```

- **No section column.** The question's place in the exam pattern comes from the subject and the question type. For JEE Main, MCQ goes to Section A and NUMERICAL to Section B. A filled `section` value is refused with a clear message.
- **No marks or negative-marks columns.** If present they are ignored with a warning. Marks, negative marks, counts, duration and pattern always come from the exam configuration.
- **Chapter and topic are optional.** A row without a chapter is a subject-level question (`chapterId = null`). A topic without a chapter is an error.
- **Question types:**
  - MCQ needs four options and an answer from A to D.
  - NUMERICAL has no options and follows the configuration's numeric rules (JEE Main: whole numbers).
  - MSQ is accepted only where the configuration allows it; no built-in configuration does today.
- **`is_bonus`** accepts YES or NO (empty means NO). It applies only to BITSAT and only to the subjects in the BITSAT bonus distribution, and bonus questions must be MCQ. JEE Main and VITEEE refuse it.
- **Content:** Unicode (including Hindi), math, LaTeX and simple HTML are kept. Image links must be HTTPS.
- **Templates:** each template carries example rows marked `[EXAMPLE – DELETE THIS ROW]`, which are refused until deleted, plus an Instructions sheet. Templates exist for BITSAT, JEE Main and VITEEE.

**Chapter Library** (`/admin/test-series/chapter-library`): organised Exam → Subject → Chapter → Topic.

- **Identity** is exam + subject + normalised name. Case, extra spaces and "&" versus "and" do not create duplicates.
- **Reuse:** existing course chapters of the same exam are reused, never copied. A chapter serves any number of series, and reusing it never copies its questions.
- **Actions:** create, rename, archive and restore chapters and topics. Usage counts show questions and test series.
- **Deletion** is possible only for unused entries created in the library. Anything referenced must be archived instead; archived entries keep working for historical tests and attempts.
- **Import matching:** the import matches chapters and topics this way, lists missing ones as NEW in the preview, and creates them when the import is confirmed. Creating them requires the CHAPTERS and TOPICS create permissions.

**Duplicates:** a question may exist once per test series. It is identified by subject, type, normalised text and options (case, spaces and HTML tags ignored). The same rule, through the same helper (`seriesDuplicateKey` / `findSeriesDuplicate` in `lib/db/questions.ts`), applies to:

- the Excel import, within the file and against the target series;
- the bulk CSV import (`/api/admin/questions/import`);
- manual create (`POST /api/admin/questions`);
- manual edit (`PUT /api/admin/questions/{id}`), checked only when the edit changes the identity, so editing other fields of an old question is never blocked.

The same question in a *different* series is always allowed. Inactive questions count as well, and the message says "(inactive)" so the admin can find the existing question.

**Series question view** (`/admin/test-series/series/{id}/questions`): questions by subject, chapter and topic, with counts, type and difficulty, and filters. In the Question Bank form the chapter is now optional ("No chapter (subject level)").

## Data and migration

No data migration is needed, and no stored record is rewritten. The changes are additive:

- New library chapters carry an `examKey` and no `courseId`. The exam of a course chapter is derived from its course when read.
- `question.chapterId` may now be `null` for new subject-level questions. Every reader shows "No chapter (subject level)".
- Import batches record `createdChapterIds` and `createdTopicIds`, plus (new) `importId`, `status`, `target`, `committedAt`, `rolledBackAt`, `rollbackReason` and `rollbackErrors`. Older batch records have no `status` and are read as committed.
- Questions, chapters, topics and draft tests created by an import carry the `importId` that created them. Nothing else reads this field.

Question IDs, old sections, published tests, results and attempt snapshots are unchanged. Exam configurations (BITSAT provisional, VITEEE pending verification, JEE Main) are unchanged.

A read-only audit of production (b511fce) found:

- 9 series and 24 questions, all with a chapter.
- 12 chapters, all course-scoped, with no duplicate names.
- 9 migrated (legacy) tests.
- No import batches and no stored patterns or categories.

Nothing there depends on the retired section column.

## Behaviour changes to know before release

1. **The duplicate check is now once per series everywhere** (see Duplicates above). Previously the bulk import refused a question text that existed anywhere in the bank, and manual create / edit did not check at all. Now all routes refuse a duplicate in the same series and allow it in another series. A manual create or edit that would duplicate a question returns 400 with the existing question's number.
2. **Published migrated tests mirror the series question list.** This was already true before this change. All 9 production series have such a test, and 8 of them are published. Importing into one of these series adds the questions to that live test for new attempts. The import detects this, shows it in the preview, and requires an explicit confirmation (otherwise it returns 409 `CONFIRM_LIVE_TEST`). See "Published tests" below for what existing attempts keep.
3. **Placement into an existing draft test.** Rows go to the section with the matching pattern key, else to the only section of that subject, else to a single unlinked section. Bonus rows go only to a bonus section.
4. **The preview applies the question-bank rule that a subject must be assigned to the series' course.**

## Published tests

An import never changes an existing question record, an attempt record or a result. It only adds new question records and extends question lists.

- **Draft tests only for "existing test".** Importing into a chosen test is refused unless the test is a Draft.
- **Mirrored published (migrated) test.** It needs the explicit confirmation above. The new questions reach it through the normal series update. When the series has attempts, that update first archives the previous question list as a version with frozen question snapshots and then increases the series version. It then rebuilds the test's published snapshot, which is what *new* attempts start from.
- **Attempts already started or submitted** keep their own frozen question snapshot (engine v2, and the legacy engine since snapshots were introduced). Older legacy attempts without a snapshot resolve their questions through their recorded paper version, which keeps the original list.

Verified over HTTP with real student attempts on the published migrated test (suite step X10):

- One attempt was in progress with an answer saved; another was submitted.
- After the confirmed import, both attempt records are byte-identical and the in-progress attempt still serves the original number of questions.
- The submitted result is unchanged.
- The in-progress attempt is then submitted and scored on its original question count.
- A new attempt receives the new question.

The offline suite (C6) covers the legacy cases: attempts with and without snapshots, and the archived version.

## Permissions

The import needs the Test Series permission. Creating new Chapter Library entries also needs both `CHAPTERS:create` and `TOPICS:create`. Reusing existing chapters and topics needs neither.

- If a file needs new entries and the admin lacks those permissions, the preview shows an error notice naming the entries, and the confirm step stays disabled.
- The commit is refused with 403, code `LIBRARY_PERMISSION_REQUIRED`, `requiredPermissions` and the list of new chapters and topics. The message explains that nothing was imported and that the admin can either ask someone with Chapter Library permissions to add the entries or change the rows to existing chapters. Nothing is written, not even a journal record.

**Role finding:** the admin roles are fixed (`lib/auth/permissions.ts`). The only roles with Test Series access, Super Admin and Academic Manager, both have full Chapter and Topic permissions. So **no built-in role can currently reach the "Test Series without chapter-create" case.** The refusal path is tested at module level; the real roles are tested over HTTP (step X15):

- An Academic Manager imports end to end, creating new library entries.
- Content Manager, Student Support and Finance Manager get 403 on the import, the history and the Chapter Library, and nothing is written.

Adding a role with that permission mix is a product decision and was not made here.

## Crash safety (import journal and recovery)

The stores are JSON files, each written atomically (temp file, fsync, rename). There is no transaction across files, so the import uses a durable journal with an import ID and an idempotent compensating rollback (`lib/testseries/import-commit.ts`):

1. **Validate everything** and check permissions and confirmation. A failure here writes nothing.
2. **Journal.** Write a `PENDING` journal record with a new `importId` into the import history store. A second import of the same file and series is refused while one is pending or committed.
3. **Write, tagged.** Create library entries, then the questions (linked to the series), then the test placement. Every record created carries the `importId`.
4. **Commit point.** Switch the journal record to `COMMITTED`, storing the question, chapter and topic ids. Only now is the import visible as imported.

**An application error** at any step triggers an immediate rollback of everything tagged with the `importId`. The journal record becomes `ROLLED_BACK` (with the reason) and is kept as the audit trail.

**A process termination or server restart** leaves a `PENDING` record. Recovery rolls back every `PENDING` import that is not running in this process. It runs:

- at server start (`instrumentation-node.ts`; logged as `[import-recovery]`);
- before every new import;
- when the import history is opened.

**The rollback is idempotent and runs in this order:**

1. Delete the draft tests the import created.
2. Remove the import's questions from draft tests and from the series list.
3. Delete the questions.
4. Delete the library entries the import created, if nothing references them.
5. Mark the journal record.

Running it again, or after it was itself interrupted, finishes the remaining work and changes nothing else. A `COMMITTED` import is never rolled back by recovery.

**Safety stop:** if a question of the import is already in a published or otherwise non-draft test, recovery does not touch it. The record becomes `ROLLBACK_FAILED` with the reason, and the history shows "Rollback incomplete — check". This cannot happen through the import itself, which places questions only in drafts or behind the live-test confirmation, and only commits after that step.

**Tested:**

- An injected exception after each step, for 3 targets.
- A real process kill (separate node process, `process.exit`) after each step, followed by recovery and a second, no-op recovery.
- An interrupted rollback.
- A re-import after a crash.
- A crash with the server stopped, then a server restart: the start-up recovery restored every store and the history showed `ROLLED_BACK` (`scripts/test-ts-import-restart-recovery.js`).

## Limitations

- **Single application instance.** The import lock and the "running now" set are in process memory (`globalThis`). Production runs one container and one Node process. Running several instances against the same data directory would need a cross-process lease before recovery could run safely.
- **Window after a crash.** Between a crash and the next recovery (at most until the next server start, import or history view), the partial questions are visible in the series list and the Question Bank. They are not in any published test unless the series has a mirrored live test and the confirmation was given; then they would also be visible to new attempts in that window. Recovery removes them from the series list.
- **Version counters.** After a rollback, a mirrored migrated test and a series whose list was changed and restored have the same content but a higher version counter.
- **Untested hardware cases.** A power cut during the write of a single store file is handled by the atomic rename and was not tested on hardware.
