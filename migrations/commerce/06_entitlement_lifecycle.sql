-- ==============================================================================
-- 10Q CHALLENGE — COMMERCE MIGRATION 08: ENTITLEMENT LIFECYCLE (Phase 2, owner-approved 2026-12-04)
--
-- Approved rules implemented here (application rules in lib/admin/enrolment-corrections.ts and
-- lib/commerce/entitlement-policy.ts):
--   * Rule 1: a new VERIFIED purchase after revocation creates a NEW entitlement. The revoked
--     enrolment is never reactivated or modified; it stays as history.
--   * Rule 3: a chargeback resolved in favour of 10Q may be reinstated (Super Admin action).
--   * C2:     a chargeback lost (funds returned) is revoked (Super Admin action).
--
-- Schema changes (no existing row is modified):
--   1. "One enrolment per student + course" becomes "at most one CURRENT (non-revoked)
--      enrolment per student + course". Every existing row satisfies the new index, because the
--      old constraint was stricter.
--   2. Correction ledger accepts REINSTATE_CHARGEBACK_WON and REVOKE_CHARGEBACK_LOST.
--   3. Student notices accept REINSTATED.
--   4. Settlement step 7 links a repeat payment only to the CURRENT enrolment; when every
--      existing enrolment is REVOKED it creates a new PROVISIONED enrolment.
-- ==============================================================================

-- 1. Current-enrolment uniqueness (revoked rows are history and may repeat).
CREATE UNIQUE INDEX IF NOT EXISTS uq_enrollment_user_course_current
    ON commerce.enrollments (user_id, course_id)
    WHERE access_state <> 'REVOKED';
CREATE INDEX IF NOT EXISTS idx_enrollments_user_course ON commerce.enrollments (user_id, course_id);
ALTER TABLE commerce.enrollments DROP CONSTRAINT IF EXISTS uq_enrollment_user_course;

-- 2. Correction actions (strict superset of the previous list).
ALTER TABLE commerce.enrollment_corrections DROP CONSTRAINT IF EXISTS chk_enrollment_correction_action;
ALTER TABLE commerce.enrollment_corrections ADD CONSTRAINT chk_enrollment_correction_action CHECK (
    action IN ('COMPLIMENTARY_GRANT', 'REVOKE_FULL_REFUND', 'SUSPEND_CHARGEBACK', 'REVIEW_NOTE',
               'REINSTATE_CHARGEBACK_WON', 'REVOKE_CHARGEBACK_LOST')
);

-- 3. Notice types (strict superset).
ALTER TABLE commerce.student_access_notices DROP CONSTRAINT IF EXISTS chk_access_notice_type;
ALTER TABLE commerce.student_access_notices ADD CONSTRAINT chk_access_notice_type CHECK (
    notice_type IN ('SUSPENDED', 'REVOKED', 'REINSTATED')
);

-- 4. Settlement procedure (steps 1–6 unchanged from migration 02; step 7 replaced).
CREATE OR REPLACE FUNCTION commerce.settle_payment_authoritative(
    p_order_id UUID,
    p_payment_attempt_id UUID,
    p_gateway_payment_id VARCHAR(128),
    p_verified_amount NUMERIC(10, 2),
    p_gateway_timestamp TIMESTAMPTZ,
    p_raw_payload JSONB
)
RETURNS TABLE (
    success BOOLEAN,
    status_code VARCHAR(32),
    payment_id UUID,
    anomaly_id UUID
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_order commerce.orders%ROWTYPE;
    v_attempt commerce.payment_attempts%ROWTYPE;
    v_payment_id UUID;
    v_anomaly_id UUID;
    v_existing_payment commerce.payments%ROWTYPE;
    v_existing_enrollment commerce.enrollments%ROWTYPE;
BEGIN
    -- 1. Lock and retrieve Order
    SELECT * INTO v_order
    FROM commerce.orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, 'ORDER_NOT_FOUND'::VARCHAR(32), NULL::UUID, NULL::UUID;
        RETURN;
    END IF;

    -- 2. Idempotency Check
    SELECT * INTO v_existing_payment
    FROM commerce.payments
    WHERE order_id = p_order_id AND settlement_status = 'SETTLED';

    IF FOUND THEN
        IF v_existing_payment.gateway_payment_id = p_gateway_payment_id THEN
            RETURN QUERY SELECT TRUE, 'ALREADY_SETTLED_IDEMPOTENT'::VARCHAR(32), v_existing_payment.id, NULL::UUID;
            RETURN;
        ELSE
            -- Conflict: Different transaction ID for already settled order
            INSERT INTO commerce.payment_anomalies (
                order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
            ) VALUES (
                p_order_id, p_payment_attempt_id, 'DUPLICATE_PAYMENT_DIFFERENT_GATEWAY_ID', 'CRITICAL', p_raw_payload, NOW()
            ) RETURNING id INTO v_anomaly_id;

            RETURN QUERY SELECT FALSE, 'DUPLICATE_PAYMENT_CONFLICT'::VARCHAR(32), v_existing_payment.id, v_anomaly_id;
            RETURN;
        END IF;
    END IF;

    -- 3. Lock and validate payment attempt
    SELECT * INTO v_attempt
    FROM commerce.payment_attempts
    WHERE id = p_payment_attempt_id AND order_id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO commerce.payment_anomalies (
            order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
        ) VALUES (
            p_order_id, p_payment_attempt_id, 'ORPHAN_SETTLEMENT_ATTEMPT_MISMATCH', 'HIGH', p_raw_payload, NOW()
        ) RETURNING id INTO v_anomaly_id;

        RETURN QUERY SELECT FALSE, 'ATTEMPT_MISMATCH'::VARCHAR(32), NULL::UUID, v_anomaly_id;
        RETURN;
    END IF;

    -- 4. Amount Verification
    IF p_verified_amount <> v_order.net_payable_amount OR p_verified_amount <> v_attempt.attempted_amount THEN
        INSERT INTO commerce.payment_anomalies (
            order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
        ) VALUES (
            p_order_id, p_payment_attempt_id, 'AMOUNT_MISMATCH', 'CRITICAL',
            jsonb_build_object(
                'expected_order_amount', v_order.net_payable_amount,
                'expected_attempt_amount', v_attempt.attempted_amount,
                'verified_amount', p_verified_amount,
                'raw', p_raw_payload
            ), NOW()
        ) RETURNING id INTO v_anomaly_id;

        RETURN QUERY SELECT FALSE, 'AMOUNT_MISMATCH'::VARCHAR(32), NULL::UUID, v_anomaly_id;
        RETURN;
    END IF;

    -- 5. Insert Settled Payment
    INSERT INTO commerce.payments (
        order_id, payment_attempt_id, gateway_name, gateway_payment_id,
        amount, currency, settlement_status, settled_at, metadata
    ) VALUES (
        p_order_id, p_payment_attempt_id, 'PAYU', p_gateway_payment_id,
        p_verified_amount, 'INR', 'SETTLED', COALESCE(p_gateway_timestamp, NOW()), p_raw_payload
    ) RETURNING id INTO v_payment_id;

    -- 6. Update Attempt & Order Status
    UPDATE commerce.payment_attempts
    SET status = 'SUCCESS',
        gateway_payment_id = p_gateway_payment_id,
        completed_at = COALESCE(p_gateway_timestamp, NOW()),
        raw_response = p_raw_payload
    WHERE id = p_payment_attempt_id;

    UPDATE commerce.orders
    SET status = 'PAID',
        updated_at = NOW()
    WHERE id = p_order_id;

    -- 7. Provision entitlement or link repeat purchase (approved Rule 1).
    --    Serialise per student + course so two concurrent settlements cannot both create one.
    PERFORM pg_advisory_xact_lock(hashtextextended('enrolment:' || v_order.user_id::text || ':' || v_order.course_id, 0));

    SELECT * INTO v_existing_enrollment
    FROM commerce.enrollments
    WHERE user_id = v_order.user_id AND course_id = v_order.course_id
      AND access_state <> 'REVOKED'
    FOR UPDATE;

    IF FOUND THEN
        -- A current enrolment exists (ACTIVE / PROVISIONED / SUSPENDED / quarantined).
        -- Its access state is NOT changed: a payment never lifts a chargeback suspension.
        INSERT INTO commerce.enrollment_payment_orders (
            enrollment_id, order_id, payment_id, linked_at, relation_type
        ) VALUES (
            v_existing_enrollment.id, p_order_id, v_payment_id, NOW(),
            CASE WHEN v_existing_enrollment.access_state = 'SUSPENDED'
                 THEN 'REPEAT_PURCHASE_WHILE_SUSPENDED' ELSE 'REPEAT_PURCHASE_ACTIVE_RENEWAL' END
        );
        IF v_existing_enrollment.access_state = 'SUSPENDED' THEN
            -- Checkout blocks this; it can only happen for an order created before the suspension.
            INSERT INTO commerce.payment_anomalies (
                order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
            ) VALUES (
                p_order_id, p_payment_attempt_id, 'PAYMENT_WHILE_ACCESS_SUSPENDED', 'HIGH',
                jsonb_build_object('enrollment_id', v_existing_enrollment.id, 'payment_id', v_payment_id), NOW()
            );
        END IF;
    ELSE
        -- No current enrolment: create a NEW entitlement. Any earlier REVOKED enrolment is left
        -- untouched and referenced in the provenance only.
        INSERT INTO commerce.enrollments (
            order_id, user_id, course_id, settlement_status, enrollment_source,
            enrolled_at, access_state, provenance_metadata
        ) VALUES (
            p_order_id, v_order.user_id, v_order.course_id, 'SETTLED', 'COMMERCE_ORDER',
            NOW(), 'PROVISIONED',
            (SELECT CASE WHEN COUNT(*) = 0 THEN NULL
                         ELSE jsonb_build_object('newEntitlementAfterRevocation', true,
                                                 'previousRevokedEnrollmentIds', jsonb_agg(e.id ORDER BY e.enrolled_at)) END
               FROM commerce.enrollments e
              WHERE e.user_id = v_order.user_id AND e.course_id = v_order.course_id AND e.access_state = 'REVOKED')
        );
    END IF;

    RETURN QUERY SELECT TRUE, 'SETTLEMENT_SUCCESS'::VARCHAR(32), v_payment_id, NULL::UUID;
END;
$$;
