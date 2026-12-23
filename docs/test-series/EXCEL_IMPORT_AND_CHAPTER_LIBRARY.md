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

**Duplicates** are checked within the file and against the target series only, using normalised content and structure. The same question may exist in different series.

**Series question view** (`/admin/test-series/series/{id}/questions`): questions by subject, chapter and topic, with counts, type and difficulty, and filters. In the Question Bank form the chapter is now optional ("No chapter (subject level)").

## Data and migration

No data migration is needed, and no stored record is rewritten. The changes are additive:

- New library chapters carry an `examKey` and no `courseId`. The exam of a course chapter is derived from its course when read.
- `question.chapterId` may now be `null` for new subject-level questions. Every reader shows "No chapter (subject level)".
- Import batches record `createdChapterIds` and `createdTopicIds`.

Question IDs, old sections, published tests, results and attempt snapshots are unchanged. Exam configurations (BITSAT provisional, VITEEE pending verification, JEE Main) are unchanged.

A read-only audit of production (b511fce) found:

- 9 series and 24 questions, all with a chapter.
- 12 chapters, all course-scoped, with no duplicate names.
- 9 migrated (legacy) tests.
- No import batches and no stored patterns or categories.

Nothing there depends on the retired section column.

## Behaviour changes to know before release

1. **The duplicate check is now per series in the question bank itself.** This also affects `POST /api/admin/questions` and `/api/admin/questions/import`. Previously a question text could exist only once in the whole bank; now the rule is once per series.
2. **Published migrated tests mirror the series question list.** This was already true before this change. All 9 production series have such a test, and 8 of them are published. Importing into one of these series adds the questions to that live test for new attempts; attempts already started keep their snapshot. The import now detects this, shows it in the preview, and requires an explicit confirmation (otherwise it returns 409 `CONFIRM_LIVE_TEST`).
3. **Placement into an existing draft test.** Rows go to the section with the matching pattern key, else to the only section of that subject, else to a single unlinked section. Bonus rows go only to a bonus section.
4. **The preview applies the question-bank rule that a subject must be assigned to the series' course.**

## Limitation

The commit runs these steps in order:

1. Create library entries.
2. Create the questions and update the series list.
3. Place them in the test.
4. Record the batch.

If any step fails, the completed steps are undone in reverse order. Tests inject a fault after every step for the bank, new-test and existing-test targets. However, a process crash *between* steps is not undone automatically. The import history and the audit log show what was written.

After a rollback, a mirrored migrated test has the same content but a higher version counter.
