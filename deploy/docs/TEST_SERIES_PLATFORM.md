# Test Series Platform — architecture and migration plan

Status: Phase A (audit) complete. Branch `feature/test-series-platform`, built on `02f23d9` (production `rel-02f23d99ff98`).

## 1. What exists today (audit)

| Area | Where | Finding |
|---|---|---|
| Test Series store | `data/test-series.json`, `lib/db/test-series.ts` | One record = one series **and** one paper (`questionIds`, `durationMinutes`, flat `markingScheme {positive, negative, sectionOverrides by subjectId}`, `versions[]` snapshots). `examTag` is free text. |
| Question Bank | `data/questions.json`, `lib/db/questions.ts` | Types `objective` (single answer, A–D) and `numerical` (range + tolerance). Each question belongs to **one** series (`question.testSeriesId` is authoritative; `lib/db/question-series.ts` mirrors it into `series.questionIds`). Reuse = copy (`copiedFromQuestionId`). |
| Exam Master | `data/exams.json`, `lib/db/exams.ts` | Catalogue/SEO records (name, slug, visibility). No pattern data. Production has overlapping names (BITSAT / BITSAT NEW 2028, JEE / JEE MAIN). |
| Attempts | `data/test-attempts.json`, `lib/db/test-attempts.ts` | File lock + mutex; `attempt.paperId` = series id; immutable question snapshots; single exam session (heartbeat, takeover guard, server clock, resume position); idempotent submit; server-side evaluation `lib/db/test-evaluation.ts` (`evaluatorVersion 1.0.0`). |
| Student engine | `app/(student)/student/tests/session/[attemptId]` | Subject filter tabs, 5-state palette, Save & Next, Mark for Review, Clear, overall timer. No sections, section timers, locks or bonus. |
| Results | `results/[attemptId]`, `buildAttemptScorecard` | Score, accuracy, subject/chapter breakdown, question review. No time analytics, no PDF. |
| Selling | `lib/commerce/test-series-rules.ts` / `-access.ts` | Owner decision 2026-12-14: a series is **either** course-linked (`courseId`) **or** independent (`TS:<id>`), never both. Entitlements from `commerce.enrollments` (PostgreSQL). Super Admin grants exist (`TestSeriesAccessPanel`). |
| PDF | `lib/commerce/invoice-pdf.ts` | Dependency-free vector PDF writer (single page, Helvetica). |

Production snapshot (read-only, 2026-12-20): 9 series (8 course-linked, 1 independent), 24 questions (each bound to one series), **no attempts file** (0 attempts), 7 exam records. Test Series purchase counts are taken by the read-only inventory in the deploy preview.

## 2. Target architecture

```
Exam (exams.json, existing)
 └─ Exam Pattern version (exam-patterns.json)            immutable once Published
      └─ uses Marking Schemes (marking-schemes.json)      reusable, snapshotted at publish
Test Series (test-series.json, existing = commercial unit, TS:<id>)
 ├─ Course bundles (test-series-bundles.json)            Model B / C
 ├─ Detail page (test-series-pages.json)                 draft / published / revisions
 └─ Individual Tests (test-papers.json)                  sections → question assignments (ids only)
      └─ Published snapshot (pattern + schemes + sections + question snapshots)
           └─ Attempts (test-attempts.json, existing)     engineVersion 2, snapshot copied at start
                └─ Result + analytics (stored on attempt) → web report + PDF
```

Decisions
1. **No second system.** The existing series record stays the commercial unit (keeps `TS:<id>` keys, slugs, course links, public pages). Individual tests are a new store under it. The existing question linker becomes Question Assignment for a test.
2. **Legacy paper = same id.** Every existing series gets one migrated test with `id = seriesId`, so existing `attempt.paperId` values and `/student/tests/<id>` URLs keep their meaning. New test ids start above `max(series id, test id)`.
3. **Questions are referenced, never copied.** Test sections hold question ids. `question.testSeriesId` stays as "origin series" metadata; it no longer limits reuse.
4. **Snapshots.** Publishing a test freezes pattern, marking schemes, sections and question content. An attempt copies the test snapshot at start. Scores are computed only from the attempt snapshot on the server. Legacy attempts keep evaluator 1.0.0 and are never re-scored.
5. **Selling (supersedes the 2026-12-14 either/or rule, per this brief).** Independent sale (enabled flag + price + sales active) and course bundles are independent relationships on the same series. Access = active bundle for a held course (inside the bundle window) **or** `TS:<id>` entitlement **or** explicitly free independent series. Payment flow unchanged.
6. **Exam mapping is not guessed.** `examTag` → exam id is ambiguous in production (two BITSAT and two JEE records). The migration does not set exam ids; the admin assigns them, and the inventory lists the series still unmapped.
7. **Storage** follows the existing content pattern: JSON stores under the runtime store, app lock + atomic writes, audit log. Entitlements stay in PostgreSQL. No PostgreSQL schema change is needed.

## 3. Migration (additive, re-runnable)

Operator tool `scripts/test-series-upgrade.js` (`inventory` read-only; `backfill` dry run by default, `--confirm` to write):
- creates `test-papers.json` rows for every series without a test (`id = seriesId`, `legacy: true`, sections built from `series.questionIds` in order, grouped by subject, marking scheme from the series' current `markingScheme`, status mirrors the series);
- creates `test-series-bundles.json` rows (`origin: legacy-courseId`) for every series with a `courseId`;
- **never writes** `test-series.json`, `questions.json`, `test-attempts.json` or any commerce table;
- stops and reports (no partial write) if a series references missing questions, duplicate ids, or a question is assigned to two series;
- audit copy + verification that every other store is byte-identical; idempotent.

Rollback: restore the two new stores from the audit copy (or delete them — the previous image never reads them), then switch to the previous image.

## 4. Phases

A audit/plan · B exams + pattern library · C marking schemes + scoring engine · D series library + selling relationships · E test builder + question assignment · F student engine (sections, timers, locks, bonus) · G student dashboard · H results + analytics · I PDF report · J security, regression, QA.

## 5. Pending decisions (not blocking implementation)

- Official 2027 patterns: the BITSAT / JEE Main / VITEEE values from the brief are configured as **Draft, unverified**. COMEDK and MET are left unconfigured.
- BITSAT bonus timer: configurable, no timer by default; confirm before publishing.
- Exam Master duplicates (BITSAT vs BITSAT NEW 2028, JEE vs JEE MAIN): admin decides the mapping.
- AI recommendations: no AI provider is configured. Level 3 uses transparent rule-based suggestions, labelled as suggestions; no ranks, percentiles or admission chances.

## Built-in exam configurations and Excel import (2026-12-21)

- **Exams for new work:** BITSAT, JEE Main and VITEEE. COMEDK is a *Hidden* category: its series, questions,
  attempts, purchases and reports are kept; students who already use it keep access; it is not offered for new work.
- **Configurations** live in code (`frontend/lib/testseries/canonical.ts`), not in a data file. IDs 9001–9199 are
  reserved; they are read-only (update / version / archive / delete return 409). A new official pattern is added as a
  new entry (same `patternKey`, version + 1). Published tests freeze their configuration in the test snapshot, so
  attempts and historical scores never change.

| Config | Exam | Lifecycle | Duration | Questions | Marks | Marking |
|---|---|---|---|---|---|---|
| 9101 / 9102 | BITSAT 2027 (Maths / Biology stream) | PROVISIONAL (2026 values) | 180 min | 130 + 12 bonus | 390 + 36 = 426 | +3 / −1 / 0 |
| 9111 | JEE Main 2027 Paper 1 | PENDING_VERIFICATION | 180 min | 75 (20 MCQ + 5 numerical × 3) | 300 | +4 / −1 / 0, integer numerical |
| 9121 / 9122 | VITEEE 2027 (Maths / Biology stream) | PENDING_VERIFICATION | 120 min (50/30/30/5/5) | 100 MCQ | 400 | +4 / −1 / 0 |

  None is VERIFIED. Marking one verified needs a reviewed code change recording official URL, document, page,
  verification date, reviewer and second reviewer.
- **Subjects** are matched by name at read time (Physics, Chemistry, Mathematics, Biology, English / LR & English,
  Logical Reasoning / LR & English, Aptitude). A section with no matching subject shows "no subject linked" and
  cannot be published until the subject exists.
- **Excel import** (`/admin/test-series/imports`, also step 4 of the create-series wizard): template per exam
  (`.xlsx` one sheet per subject + Bonus + Instructions, or `.csv`); preview writes nothing; commit is all-or-nothing,
  never overwrites, and a file can be imported once (batch id = sha-256 of configuration + rows, history in
  `ts-question-imports.json`). Chapters and topics must already exist. Marks always come from the configuration;
  `marks` / `negative_marks` columns are ignored with a warning.
- **Known limit:** where English and Logical Reasoning share one subject ("LR & English"), the publish check counts
  BITSAT bonus questions per subject; the importer enforces "no English bonus" by section name.
- Tests: `scripts/test-ts-final-offline.js` (offline), `scripts/test-ts-final-http.js` (isolated environment).
