# Academic libraries, resource placements, ordering and admin drafts

Operator reference for the academic-libraries release. It covers what changed in the data,
how to migrate and verify, and how to roll back.

## 1. What changed in the data (all additive)

| Store | Change | Previous release |
|---|---|---|
| `chapter-placements.json` (new) | One row per chapter in a course other than its home. Origin rows (`origin: true`) record the home mapping. | Ignored |
| `topic-placements.json` (new) | Same for topics (course + chapter + topic). | Ignored |
| `admin-drafts.json` (new) | Server-side drafts per administrator and record. These are never the record itself. | Ignored |
| `video-assignments.json`, `document-assignments.json` | `subjectId` / `chapterId` may be `null`. This allows course-level and subject-level resources. | Skipped by the old reader: rows with a null chapter, and rows in a reuse context (the chapter's home is another course). Verified against 709567d `assignmentStillValid`. |
| `subjects.json`, `chapters.json`, `topics.json` | Optional `archived`, `archivedAt`, `archivedBy` fields. | Ignored |
| `test-series.json` | Optional `displayOrder` field. | Ignored |
| `course-subjects.json` | Saved diff-based. Existing row ids and their order are kept. | Same format |
| PostgreSQL `learning.student_topic_progress` | Migration `12_topic_progress_context` (`migrations/learning/03_topic_progress_context.sql`). Adds the unique index `uq_student_topic_context (user_id, course_id, chapter_id, topic_id)` first, then drops `uq_student_topic_unique (user_id, topic_id)`. No row is changed. | The previous release reads per topic. Rows for the same topic in a second course exist only after the new release has run. |

IDs are never regenerated. Nothing is merged by name. A master's own fields (`chapter.courseId`, `chapter.subjectId`,
`topic.courseId`, `topic.chapterId`, `displayOrder`) remain authoritative for its home context.

## 2. Migration procedure (production)

1. **Inventory (read-only).** Run this before the deploy, inside the operator container. It writes nothing.
   `tenq-operator academic-upgrade inventory`
   - It reports store counts, duplicate ids, foreign-key issues, the placement mapping and topic-progress facts.
   - Exit code 3 means it found ambiguity, for example a progress row whose recorded course/chapter has no
     current placement. Those rows are kept exactly as recorded and are never re-mapped or duplicated.
     A human decides what happens to them.
2. **Backup.** Take a verified protected backup as part of the deploy script.
3. **Deploy** the new image. PostgreSQL migration 12 applies automatically on the first database connection,
   under the advisory lock, with object verification.
4. **Backfill.** Run the dry run first, then confirm.
   `tenq-operator academic-upgrade backfill --operator "<name>"` (dry run)
   `tenq-operator academic-upgrade backfill --operator "<name>" --confirm`
   - It writes one origin row per chapter and per topic.
   - It copies both placement stores to `<DATA_STORE_DIR>/audit/academic-backfill-<ts>/` first.
   - It re-reads and verifies afterwards: every other store must be byte-identical, with no drift and no duplicates.
   - It appends an audit line to `audit/operations.log.jsonl`.
   - It is re-runnable; a second run reports `NOTHING_TO_DO`.
5. **Re-run the inventory** and compare the counts with step 1.

## 3. Rollback

- **Application:** retag the previous image (`rel-<previous>`) with the deploy script's rollback path.
  The new JSON stores and fields are ignored by the previous release.
- **Backfill:** restore `chapter-placements.json` and `topic-placements.json` from the audit copy.
  Reads never depend on origin rows.
- **PostgreSQL index:** keep it unless the old constraint is required. The procedure is in the header of
  `03_topic_progress_context.sql`. First confirm that no user has two rows for one topic. If such rows exist
  (same topic progressed in two courses), they must be resolved by a person before the old constraint can be
  re-added. Never delete them automatically.
- **Full data rollback:** use the protected backup taken by the deploy script (see `RESTORE_GUIDE.md`).

## 4. Ordering: where it lives and known limitations

Order is saved server-side through `/api/admin/ordering`. Each save carries a version hash; a concurrent change
returns `409` with the current order, and order values are renumbered 1..n.

| Scope | Stored on |
|---|---|
| Courses, subjects, exams | Master `displayIndex` |
| Test Series | `test-series.displayOrder` |
| Subjects in a course | `course-subjects.displayOrder` |
| Chapters in a course + subject | Home: master `displayOrder`; reuse: placement row |
| Topics in a course + chapter | Home: master `displayOrder`; reuse: placement row |
| Videos / documents at course, subject, chapter or topic level | Own placement: master `displayOrder`; library placements: assignment row |
| Test Series questions | `questionIds` order, with version check (`expectedVersion`, now enforced inside the lock) |

Limitations (no editable records or no ordering field, so no new module was invented):

- **Blogs** are ordered by publication date. There is no order field, and the blog list is chronological by design.
- **Homepage** sections are not editable in the admin panel, so there is nothing to order.
- **Mentorship and other static pages** have no admin editor.
- **Question Bank** questions have no global order. Their order exists only inside a Test Series (see above).

## 5. Drafts and the unsaved-changes guard

- Drafts are stored per administrator and record (`entityType` + record id or `new`).
- Concurrency is optimistic: a stale `expectedVersion` returns `409`.
- Size cap: 512 KB per draft; at most 200 drafts per administrator.
- Saving a draft never writes the record and never changes its status.
- Discarding never deletes a published record or a saved draft.
- The blog editor's "Save as Draft" button, which sets the article status to Draft, is shown only for new or
  draft articles. A live article can be unpublished only deliberately, through its Status field.
