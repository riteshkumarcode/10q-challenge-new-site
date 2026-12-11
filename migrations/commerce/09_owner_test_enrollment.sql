-- ==============================================================================
-- 10Q CHALLENGE: owner Test Enrollment (2026-12-12, owner-approved)
--
-- A Super Admin can give a test student account classroom access to a course without any order,
-- payment or invoice. Test enrolments are a separate source (OWNER_TEST) with no settlement
-- (NOT_APPLICABLE, order_id NULL), so revenue, payments, invoices and reconciliation never
-- see them. Every grant and revoke is an append-only correction row plus an admin audit row.
--
-- Both constraints are strict supersets of the previous ones, so every existing row still
-- satisfies them. No data is changed.
-- ==============================================================================

ALTER TABLE commerce.enrollments DROP CONSTRAINT IF EXISTS chk_enrollment_source_status;
ALTER TABLE commerce.enrollments ADD CONSTRAINT chk_enrollment_source_status CHECK (
    (enrollment_source IN ('COMMERCE_ORDER', 'INTERNAL_FREE_GRANT') AND settlement_status = 'SETTLED' AND order_id IS NOT NULL)
    OR
    (enrollment_source = 'LEGACY_MIGRATION' AND settlement_status = 'UNVERIFIED_HISTORICAL')
    OR
    (enrollment_source = 'MANUAL_REVIEW_QUARANTINE' AND settlement_status = 'UNVERIFIED_HISTORICAL')
    OR
    (enrollment_source = 'COMPLIMENTARY_GRANT' AND settlement_status = 'NOT_APPLICABLE' AND order_id IS NULL)
    OR
    (enrollment_source = 'OWNER_TEST' AND settlement_status = 'NOT_APPLICABLE' AND order_id IS NULL)
);

ALTER TABLE commerce.enrollment_corrections DROP CONSTRAINT IF EXISTS chk_enrollment_correction_action;
ALTER TABLE commerce.enrollment_corrections ADD CONSTRAINT chk_enrollment_correction_action CHECK (
    action IN ('COMPLIMENTARY_GRANT', 'REVOKE_FULL_REFUND', 'SUSPEND_CHARGEBACK', 'REVIEW_NOTE',
               'REINSTATE_CHARGEBACK_WON', 'REVOKE_CHARGEBACK_LOST',
               'TEST_ENROLMENT_GRANT', 'TEST_ENROLMENT_REVOKE')
);

-- Marker object used by the migration runner to confirm this migration ran, and a convenient
-- read-only list of test enrolments for operators.
CREATE OR REPLACE VIEW commerce.owner_test_enrollments AS
    SELECT id, user_id, course_id, access_state, enrolled_at, provenance_metadata
    FROM commerce.enrollments
    WHERE enrollment_source = 'OWNER_TEST';
