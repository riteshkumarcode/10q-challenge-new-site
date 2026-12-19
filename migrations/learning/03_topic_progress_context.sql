-- ==============================================================================
-- 10Q CHALLENGE — Academic libraries: topic progress per COURSE CONTEXT
--
-- A Topic Master can now be placed in more than one course (topic-placements.json). Progress for
-- the same topic in two courses must stay independent, so the uniqueness of
-- learning.student_topic_progress widens from (user_id, topic_id) to
-- (user_id, course_id, chapter_id, topic_id).
--
-- Additive and backwards compatible:
--   * no row is inserted, updated or deleted; every historical row keeps its id and values;
--   * every existing row already satisfies the new (wider) uniqueness, because the old
--     constraint guaranteed at most one row per (user_id, topic_id);
--   * the new unique index is created BEFORE the old constraint is dropped, so uniqueness is
--     enforced at every moment.
-- Idempotent: safe to run repeatedly.
--
-- Rollback (only if no user has two rows for one topic, i.e. the query below returns nothing):
--   SELECT user_id, topic_id, COUNT(*) FROM learning.student_topic_progress
--     GROUP BY user_id, topic_id HAVING COUNT(*) > 1;
--   ALTER TABLE learning.student_topic_progress
--     ADD CONSTRAINT uq_student_topic_unique UNIQUE (user_id, topic_id);
--   (the extra index uq_student_topic_context can stay; it is harmless to the previous release)
-- ==============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uq_student_topic_context
    ON learning.student_topic_progress (user_id, course_id, chapter_id, topic_id);

ALTER TABLE learning.student_topic_progress
    DROP CONSTRAINT IF EXISTS uq_student_topic_unique;
