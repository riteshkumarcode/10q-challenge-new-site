-- ==============================================================================
-- 10Q CHALLENGE — commerce/learning migration, registry version "10_student_uuid" (Phase 4.3)
--
-- Finalised from migrations/drafts/commerce_10_student_uuid.DRAFT.sql (the draft is kept unchanged
-- as the historical record). Owner direction D-13 option A: permanent UUID identities from the
-- first registration. Registered in frontend/lib/commerce/db.ts.
--
-- What it does (additive only; every statement is idempotent):
--   1. Adds a NULLABLE student_uuid (= the account's users.publicId, UUIDv7, issued by the auth
--      module) next to every integer user_id / student_id used for ownership.
--   2. A BEFORE INSERT trigger copies the order's student_uuid onto enrolments, invoices and coupon
--      redemptions that reference an order. This covers the rows written inside the stored
--      settlement / entitlement / order-lifecycle procedures (migrations 02, 06, 07) without
--      changing those procedures. A row that carries a DIFFERENT student_uuid from its order is
--      refused (integrity guard).
--
-- What it deliberately does NOT do:
--   * No backfill. Existing rows keep NULL. The trigger fires on INSERT only, never on UPDATE, and
--     never derives a UUID from an integer id. Historical rows need the separate, owner-approved
--     reconciliation (drafts/commerce_11_student_uuid_backfill.DRAFT.sql, D-2 option B only).
--   * No NOT NULL constraint: development and acceptance stores contain historical rows and
--     accounts without a publicId. On the empty production store every new row is written with a
--     value by the application (see 10Q_PHASE4_3_WORKSTREAM3_APPROVAL_REPORT.md, verification).
--
-- Rollback (only if no student_uuid value has been written, or after exporting them):
--   DROP TRIGGER IF EXISTS trg_enrollments_student_uuid ON commerce.enrollments;
--   DROP TRIGGER IF EXISTS trg_invoices_student_uuid ON commerce.invoices;
--   DROP TRIGGER IF EXISTS trg_coupon_redemptions_student_uuid ON commerce.coupon_redemptions;
--   DROP FUNCTION IF EXISTS commerce.inherit_student_uuid_from_order();
--   DROP INDEX IF EXISTS commerce.idx_orders_student_uuid;          (and the other two indexes)
--   ALTER TABLE commerce.orders DROP COLUMN IF EXISTS student_uuid;  (repeat for each table)
--   DELETE FROM commerce.schema_migrations WHERE version = '10_student_uuid';
-- ==============================================================================
ALTER TABLE commerce.orders                       ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE commerce.enrollments                  ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE commerce.invoices                     ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE commerce.coupon_redemptions           ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE commerce.student_access_notices       ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_doubts               ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_notes                ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_content_progress     ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_topic_progress       ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_course_activity      ADD COLUMN IF NOT EXISTS student_uuid UUID;
ALTER TABLE learning.student_learning_events      ADD COLUMN IF NOT EXISTS student_uuid UUID;

CREATE INDEX IF NOT EXISTS idx_orders_student_uuid      ON commerce.orders(student_uuid)      WHERE student_uuid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_enrollments_student_uuid ON commerce.enrollments(student_uuid) WHERE student_uuid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_doubts_student_uuid      ON learning.student_doubts(student_uuid) WHERE student_uuid IS NOT NULL;

CREATE OR REPLACE FUNCTION commerce.inherit_student_uuid_from_order() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    order_uuid UUID;
BEGIN
    IF NEW.order_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT o.student_uuid INTO order_uuid FROM commerce.orders o WHERE o.id = NEW.order_id;
    IF order_uuid IS NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.student_uuid IS NULL THEN
        NEW.student_uuid := order_uuid;
    ELSIF NEW.student_uuid <> order_uuid THEN
        RAISE EXCEPTION 'STUDENT_UUID_MISMATCH: % row student_uuid does not match its order', TG_TABLE_NAME
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enrollments_student_uuid ON commerce.enrollments;
CREATE TRIGGER trg_enrollments_student_uuid BEFORE INSERT ON commerce.enrollments
    FOR EACH ROW EXECUTE FUNCTION commerce.inherit_student_uuid_from_order();

DROP TRIGGER IF EXISTS trg_invoices_student_uuid ON commerce.invoices;
CREATE TRIGGER trg_invoices_student_uuid BEFORE INSERT ON commerce.invoices
    FOR EACH ROW EXECUTE FUNCTION commerce.inherit_student_uuid_from_order();

DROP TRIGGER IF EXISTS trg_coupon_redemptions_student_uuid ON commerce.coupon_redemptions;
CREATE TRIGGER trg_coupon_redemptions_student_uuid BEFORE INSERT ON commerce.coupon_redemptions
    FOR EACH ROW EXECUTE FUNCTION commerce.inherit_student_uuid_from_order();
