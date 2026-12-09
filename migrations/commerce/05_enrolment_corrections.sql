-- ==============================================================================
-- 10Q CHALLENGE — COMMERCE MIGRATION 05: ENROLMENT CORRECTIONS (Phase 2)
-- Additive only. No existing row is modified by this migration.
--
-- Business rules implemented by the application layer (lib/admin/enrolment-corrections.ts):
--   * Complimentary access: Super Admin only, mandatory reason, immutable record.
--   * Full CONFIRMED refund  -> access REVOKED after verification.
--   * Confirmed chargeback   -> access SUSPENDED pending investigation.
--   * Pending refund / partial refund -> access preserved (no correction allowed).
--   * Unverified historical enrolments -> quarantined for review; access preserved.
-- ==============================================================================

-- 1. Allow complimentary grants without fabricating an order or payment.
--    The constraint is a strict superset of the original: every existing row still satisfies it.
ALTER TABLE commerce.enrollments DROP CONSTRAINT IF EXISTS chk_enrollment_source_status;
ALTER TABLE commerce.enrollments ADD CONSTRAINT chk_enrollment_source_status CHECK (
    (enrollment_source IN ('COMMERCE_ORDER', 'INTERNAL_FREE_GRANT') AND settlement_status = 'SETTLED' AND order_id IS NOT NULL)
    OR
    (enrollment_source = 'LEGACY_MIGRATION' AND settlement_status = 'UNVERIFIED_HISTORICAL')
    OR
    (enrollment_source = 'MANUAL_REVIEW_QUARANTINE' AND settlement_status = 'UNVERIFIED_HISTORICAL')
    OR
    (enrollment_source = 'COMPLIMENTARY_GRANT' AND settlement_status = 'NOT_APPLICABLE' AND order_id IS NULL)
);

-- 2. Immutable ledger of every enrolment correction (append-only).
CREATE TABLE IF NOT EXISTS commerce.enrollment_corrections (
    id BIGSERIAL PRIMARY KEY,
    idempotency_key VARCHAR(100) NOT NULL UNIQUE,
    action VARCHAR(40) NOT NULL,
    enrollment_id UUID REFERENCES commerce.enrollments(id) ON DELETE RESTRICT,
    order_id UUID REFERENCES commerce.orders(id) ON DELETE RESTRICT,
    user_id BIGINT NOT NULL,
    course_id VARCHAR(64) NOT NULL,
    previous_access_state VARCHAR(32),
    new_access_state VARCHAR(32),
    reason TEXT NOT NULL,
    evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    request_fingerprint VARCHAR(64) NOT NULL,
    effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor_admin_id BIGINT NOT NULL,
    actor_admin_role VARCHAR(32) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_enrollment_correction_action CHECK (
        action IN ('COMPLIMENTARY_GRANT', 'REVOKE_FULL_REFUND', 'SUSPEND_CHARGEBACK', 'REVIEW_NOTE')
    ),
    CONSTRAINT chk_enrollment_correction_reason CHECK (char_length(btrim(reason)) >= 10)
);

CREATE INDEX IF NOT EXISTS idx_enrollment_corrections_user ON commerce.enrollment_corrections(user_id);
CREATE INDEX IF NOT EXISTS idx_enrollment_corrections_enrollment ON commerce.enrollment_corrections(enrollment_id);

CREATE OR REPLACE FUNCTION commerce.forbid_enrollment_correction_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'commerce.enrollment_corrections is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_enrollment_corrections_immutable ON commerce.enrollment_corrections;
CREATE TRIGGER trg_enrollment_corrections_immutable
    BEFORE UPDATE OR DELETE ON commerce.enrollment_corrections
    FOR EACH ROW EXECUTE FUNCTION commerce.forbid_enrollment_correction_change();

-- 3. Student-facing notices for suspension / revocation (reason, effective date, support route)
--    with e-mail delivery tracking. Delivery fields are the only updatable columns.
CREATE TABLE IF NOT EXISTS commerce.student_access_notices (
    id BIGSERIAL PRIMARY KEY,
    correction_id BIGINT NOT NULL UNIQUE REFERENCES commerce.enrollment_corrections(id) ON DELETE RESTRICT,
    user_id BIGINT NOT NULL,
    course_id VARCHAR(64) NOT NULL,
    notice_type VARCHAR(20) NOT NULL,
    reason TEXT NOT NULL,
    effective_at TIMESTAMPTZ NOT NULL,
    support_route TEXT NOT NULL,
    email_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    email_error TEXT,
    email_attempts INT NOT NULL DEFAULT 0,
    last_email_attempt_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_access_notice_type CHECK (notice_type IN ('SUSPENDED', 'REVOKED')),
    CONSTRAINT chk_access_notice_email_status CHECK (email_status IN ('PENDING', 'SENT', 'FAILED', 'NOT_CONFIGURED'))
);

CREATE INDEX IF NOT EXISTS idx_access_notices_user ON commerce.student_access_notices(user_id);

CREATE OR REPLACE FUNCTION commerce.guard_access_notice_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'commerce.student_access_notices rows cannot be deleted';
    END IF;
    IF NEW.correction_id IS DISTINCT FROM OLD.correction_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.course_id IS DISTINCT FROM OLD.course_id
       OR NEW.notice_type IS DISTINCT FROM OLD.notice_type
       OR NEW.reason IS DISTINCT FROM OLD.reason
       OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
       OR NEW.support_route IS DISTINCT FROM OLD.support_route
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'commerce.student_access_notices notice content is immutable';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_access_notices_guard ON commerce.student_access_notices;
CREATE TRIGGER trg_access_notices_guard
    BEFORE UPDATE OR DELETE ON commerce.student_access_notices
    FOR EACH ROW EXECUTE FUNCTION commerce.guard_access_notice_update();
