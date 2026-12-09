-- ==============================================================================
-- 10Q CHALLENGE — COMMERCE MIGRATION 09: ORDER LIFECYCLE (Phase 2, owner-approved 2026-12-04)
-- Registry version: 09_order_lifecycle   (file numbering is per directory; see lib/commerce/db.ts)
--
-- Approved decisions implemented here (application side: lib/commerce/order-service.ts):
--   * R4: one active pending order per student + course (partial unique index); pending orders
--     expire 30 minutes after creation (database clock, TIMESTAMPTZ); an expired order never
--     grants access. A verified payment that arrives after expiry is RECORDED (payment state
--     RECEIVED_LATE) and opens a reconciliation case; it is never discarded. If the student
--     already has access, the case is a duplicate-payment case.
--   * A3: an order cancelled because its course was archived never grants access; a verified
--     late payment against it is recorded and flagged for refund / reconciliation.
--   * A2: normal course expiry after the order was created does not block settlement (checked
--     in the application, where course data lives); this migration only stores the course
--     validity context on the order.
--   * Duplicate payments: a verified payment for a course the student already has access to is
--     linked (no second enrolment, as in migration 08) and now ALSO opens a reconciliation case.
--
-- Existing rows: no paid, refunded, disputed or settled record is modified. Only orders still
-- in PENDING_PAYMENT can change, and only through the audited expiry below (payment_events).
-- Refunds are never issued automatically.
--
-- Manual rollback (no automatic down-migrations in this framework):
--   DROP INDEX commerce.uq_orders_one_pending_per_student_course;
--   re-run the CREATE OR REPLACE FUNCTION block of 06_entitlement_lifecycle.sql;
--   the added columns, table, functions and check values are additive and may stay
--   (orders in EXPIRED / payments in RECEIVED_LATE must be reviewed before narrowing checks).
-- ==============================================================================

-- 1. Order lifecycle columns (additive).
ALTER TABLE commerce.orders
    ADD COLUMN IF NOT EXISTS course_context JSONB,
    ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancellation_reason VARCHAR(64);

-- 2. Status values (strict supersets of the previous lists).
ALTER TABLE commerce.orders DROP CONSTRAINT IF EXISTS chk_orders_status;
ALTER TABLE commerce.orders ADD CONSTRAINT chk_orders_status CHECK (
    status IN ('PENDING_PAYMENT', 'PAID', 'FAILED', 'CANCELLED', 'EXPIRED',
               'REFUND_REQUESTED', 'PARTIALLY_REFUNDED', 'REFUNDED')
);
ALTER TABLE commerce.payments DROP CONSTRAINT IF EXISTS chk_payments_settlement_status;
ALTER TABLE commerce.payments ADD CONSTRAINT chk_payments_settlement_status CHECK (
    settlement_status IN ('PENDING', 'SETTLED', 'UNVERIFIED_HISTORICAL', 'FAILED', 'REVERSED', 'CANCELLED',
                          'RECEIVED_LATE')
);

-- 3. Single source of truth for the pending-order lifetime (approved: 30 minutes).
CREATE OR REPLACE FUNCTION commerce.pending_order_ttl() RETURNS INTERVAL
LANGUAGE sql IMMUTABLE AS $$ SELECT INTERVAL '30 minutes' $$;

-- 4. Audited expiry of stale pending orders. NULL filters mean "all". Orders whose expires_at
--    was never set (created before this migration) expire at created_at + TTL. Rows locked by a
--    concurrent settlement are skipped; the settlement applies the same rule itself.
CREATE OR REPLACE FUNCTION commerce.expire_pending_orders(p_user_id BIGINT, p_course_id VARCHAR, p_source VARCHAR)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_count INTEGER := 0;
    r RECORD;
BEGIN
    FOR r IN
        SELECT id, created_at, expires_at
          FROM commerce.orders
         WHERE status = 'PENDING_PAYMENT'
           AND (p_user_id IS NULL OR user_id = p_user_id)
           AND (p_course_id IS NULL OR course_id = p_course_id)
           AND COALESCE(expires_at, created_at + commerce.pending_order_ttl()) <= NOW()
         FOR UPDATE SKIP LOCKED
    LOOP
        UPDATE commerce.orders SET status = 'EXPIRED', expired_at = NOW(), updated_at = NOW() WHERE id = r.id;
        UPDATE commerce.payment_attempts SET status = 'EXPIRED', completed_at = COALESCE(completed_at, NOW())
         WHERE order_id = r.id AND status IN ('INITIATED', 'SUBMITTED_TO_GATEWAY');
        UPDATE commerce.coupon_redemptions SET redemption_status = 'RELEASED', released_at = NOW()
         WHERE order_id = r.id AND redemption_status = 'RESERVED';
        INSERT INTO commerce.payment_events (order_id, event_type, severity, source, payload, created_at)
        VALUES (r.id, 'ORDER_EXPIRED', 'INFO', LEFT(COALESCE(p_source, 'SYSTEM'), 32),
                jsonb_build_object('previousStatus', 'PENDING_PAYMENT', 'createdAt', r.created_at,
                                   'expiresAt', COALESCE(r.expires_at, r.created_at + commerce.pending_order_ttl()),
                                   'expiryDerivedFromCreatedAt', r.expires_at IS NULL), NOW());
        v_count := v_count + 1;
    END LOOP;
    RETURN v_count;
END;
$$;

-- 5. Existing duplicate pending orders (auditable policy): for each student + course the NEWEST
--    pending order is kept; older ones are expired with an audit event. Nothing is deleted.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT id, created_at, expires_at FROM (
            SELECT id, created_at, expires_at,
                   row_number() OVER (PARTITION BY user_id, course_id ORDER BY created_at DESC, id DESC) AS rn
              FROM commerce.orders WHERE status = 'PENDING_PAYMENT') ranked
         WHERE rn > 1
    LOOP
        UPDATE commerce.orders SET status = 'EXPIRED', expired_at = NOW(), updated_at = NOW() WHERE id = r.id;
        UPDATE commerce.payment_attempts SET status = 'EXPIRED', completed_at = COALESCE(completed_at, NOW())
         WHERE order_id = r.id AND status IN ('INITIATED', 'SUBMITTED_TO_GATEWAY');
        UPDATE commerce.coupon_redemptions SET redemption_status = 'RELEASED', released_at = NOW()
         WHERE order_id = r.id AND redemption_status = 'RESERVED';
        INSERT INTO commerce.payment_events (order_id, event_type, severity, source, payload, created_at)
        VALUES (r.id, 'ORDER_EXPIRED', 'WARN', 'MIGRATION_09',
                jsonb_build_object('previousStatus', 'PENDING_PAYMENT', 'reason', 'DUPLICATE_PENDING_ORDER_RESOLUTION',
                                   'policy', 'newest pending order per student and course kept; older ones expired',
                                   'createdAt', r.created_at), NOW());
    END LOOP;
END $$;

-- 6. At most one active pending order per student + course (database-level safeguard).
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_one_pending_per_student_course
    ON commerce.orders (user_id, course_id)
    WHERE status = 'PENDING_PAYMENT';
CREATE INDEX IF NOT EXISTS idx_orders_user_course ON commerce.orders (user_id, course_id);

-- 7. Reconciliation cases: one per gateway payment (idempotent). Refunds are manual.
CREATE TABLE IF NOT EXISTS commerce.payment_reconciliation_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_type VARCHAR(48) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    order_id UUID NOT NULL REFERENCES commerce.orders(id) ON DELETE RESTRICT,
    payment_id UUID NOT NULL REFERENCES commerce.payments(id) ON DELETE RESTRICT,
    payment_attempt_id UUID REFERENCES commerce.payment_attempts(id) ON DELETE RESTRICT,
    gateway_payment_id VARCHAR(128) NOT NULL,
    user_id BIGINT NOT NULL,
    course_id VARCHAR(64) NOT NULL,
    amount NUMERIC(10, 2) NOT NULL,
    reason TEXT NOT NULL,
    existing_enrollment_id UUID REFERENCES commerce.enrollments(id) ON DELETE RESTRICT,
    context JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    resolved_by BIGINT,
    resolution_reference VARCHAR(100),
    resolution_note TEXT,
    CONSTRAINT uq_reconciliation_gateway_payment UNIQUE (gateway_payment_id),
    CONSTRAINT chk_reconciliation_case_type CHECK (
        case_type IN ('LATE_PAYMENT_EXPIRED_ORDER', 'LATE_PAYMENT_CANCELLED_ORDER',
                      'LATE_PAYMENT_COURSE_ARCHIVED', 'DUPLICATE_PAYMENT_EXISTING_ACCESS')
    ),
    CONSTRAINT chk_reconciliation_status CHECK (status IN ('OPEN', 'REFUND_INITIATED', 'REFUNDED', 'CLOSED')),
    CONSTRAINT chk_reconciliation_resolution CHECK (
        status = 'OPEN'
        OR (resolved_by IS NOT NULL AND char_length(btrim(COALESCE(resolution_note, ''))) >= 10
            AND (status NOT IN ('REFUND_INITIATED', 'REFUNDED') OR resolution_reference IS NOT NULL))
    )
);
CREATE INDEX IF NOT EXISTS idx_reconciliation_status ON commerce.payment_reconciliation_cases (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_user ON commerce.payment_reconciliation_cases (user_id);

-- 8. Settlement procedure (steps 1–6 and 7 from migration 08; adds 2b/2c, the late-payment
--    path, and a reconciliation case for duplicate payments in step 7).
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
    v_late_reason VARCHAR(64);
    v_has_access BOOLEAN := FALSE;
    v_access_enrollment_id UUID;
    v_case_type VARCHAR(48);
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
            INSERT INTO commerce.payment_anomalies (
                order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
            ) VALUES (
                p_order_id, p_payment_attempt_id, 'DUPLICATE_PAYMENT_DIFFERENT_GATEWAY_ID', 'CRITICAL', p_raw_payload, NOW()
            ) RETURNING id INTO v_anomaly_id;

            RETURN QUERY SELECT FALSE, 'DUPLICATE_PAYMENT_CONFLICT'::VARCHAR(32), v_existing_payment.id, v_anomaly_id;
            RETURN;
        END IF;
    END IF;

    -- 2b. Idempotency for a late payment already recorded on this order.
    SELECT * INTO v_existing_payment
    FROM commerce.payments
    WHERE order_id = p_order_id AND settlement_status = 'RECEIVED_LATE';

    IF FOUND THEN
        IF v_existing_payment.gateway_payment_id = p_gateway_payment_id THEN
            RETURN QUERY SELECT FALSE, 'LATE_PAYMENT_IDEMPOTENT'::VARCHAR(32), v_existing_payment.id, NULL::UUID;
            RETURN;
        ELSE
            INSERT INTO commerce.payment_anomalies (
                order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
            ) VALUES (
                p_order_id, p_payment_attempt_id, 'DUPLICATE_PAYMENT_DIFFERENT_GATEWAY_ID', 'CRITICAL', p_raw_payload, NOW()
            ) RETURNING id INTO v_anomaly_id;

            RETURN QUERY SELECT FALSE, 'DUPLICATE_PAYMENT_CONFLICT'::VARCHAR(32), v_existing_payment.id, v_anomaly_id;
            RETURN;
        END IF;
    END IF;

    -- 2c. Order lifecycle (R4 / A3): an expired or cancelled order never grants access.
    IF v_order.status = 'PENDING_PAYMENT'
       AND COALESCE(v_order.expires_at, v_order.created_at + commerce.pending_order_ttl()) <= NOW() THEN
        UPDATE commerce.orders SET status = 'EXPIRED', expired_at = NOW(), updated_at = NOW() WHERE id = p_order_id;
        UPDATE commerce.coupon_redemptions SET redemption_status = 'RELEASED', released_at = NOW()
         WHERE order_id = p_order_id AND redemption_status = 'RESERVED';
        INSERT INTO commerce.payment_events (order_id, payment_attempt_id, event_type, severity, source, payload, created_at)
        VALUES (p_order_id, p_payment_attempt_id, 'ORDER_EXPIRED', 'INFO', 'SETTLEMENT',
                jsonb_build_object('previousStatus', 'PENDING_PAYMENT', 'createdAt', v_order.created_at,
                                   'expiresAt', COALESCE(v_order.expires_at, v_order.created_at + commerce.pending_order_ttl())), NOW());
        v_order.status := 'EXPIRED';
    END IF;

    IF v_order.status = 'EXPIRED' THEN
        v_late_reason := 'ORDER_EXPIRED';
    ELSIF v_order.status = 'CANCELLED' THEN
        v_late_reason := COALESCE(v_order.cancellation_reason, 'ORDER_CANCELLED');
    ELSIF v_order.status NOT IN ('PENDING_PAYMENT', 'PAID') THEN
        INSERT INTO commerce.payment_anomalies (
            order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at
        ) VALUES (
            p_order_id, p_payment_attempt_id, 'ORDER_NOT_PAYABLE', 'CRITICAL',
            jsonb_build_object('orderStatus', v_order.status, 'gatewayPaymentId', p_gateway_payment_id), NOW()
        ) RETURNING id INTO v_anomaly_id;
        RETURN QUERY SELECT FALSE, 'ORDER_NOT_PAYABLE'::VARCHAR(32), NULL::UUID, v_anomaly_id;
        RETURN;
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

    -- 4b. Late payment: record the verified payment, grant nothing, open a reconciliation case.
    IF v_late_reason IS NOT NULL THEN
        INSERT INTO commerce.payments (
            order_id, payment_attempt_id, gateway_name, gateway_payment_id,
            amount, currency, settlement_status, settled_at, metadata
        ) VALUES (
            p_order_id, p_payment_attempt_id, 'PAYU', p_gateway_payment_id,
            p_verified_amount, 'INR', 'RECEIVED_LATE', COALESCE(p_gateway_timestamp, NOW()), p_raw_payload
        ) RETURNING id INTO v_payment_id;

        UPDATE commerce.payment_attempts
        SET status = 'SUCCESS',
            gateway_payment_id = p_gateway_payment_id,
            completed_at = COALESCE(p_gateway_timestamp, NOW()),
            raw_response = p_raw_payload
        WHERE id = p_payment_attempt_id;

        SELECT e.id INTO v_access_enrollment_id
          FROM commerce.enrollments e
         WHERE e.user_id = v_order.user_id AND e.course_id = v_order.course_id
           AND e.access_state IN ('ACTIVE', 'PROVISIONED')
         ORDER BY e.enrolled_at DESC
         LIMIT 1;
        v_has_access := v_access_enrollment_id IS NOT NULL;

        v_case_type := CASE
            WHEN v_late_reason = 'COURSE_ARCHIVED' THEN 'LATE_PAYMENT_COURSE_ARCHIVED'
            WHEN v_late_reason = 'ORDER_EXPIRED' AND v_has_access THEN 'DUPLICATE_PAYMENT_EXISTING_ACCESS'
            WHEN v_late_reason = 'ORDER_EXPIRED' THEN 'LATE_PAYMENT_EXPIRED_ORDER'
            ELSE 'LATE_PAYMENT_CANCELLED_ORDER' END;

        INSERT INTO commerce.payment_reconciliation_cases (
            case_type, order_id, payment_id, payment_attempt_id, gateway_payment_id, user_id, course_id,
            amount, reason, existing_enrollment_id, context
        ) VALUES (
            v_case_type, p_order_id, v_payment_id, p_payment_attempt_id, p_gateway_payment_id,
            v_order.user_id, v_order.course_id, p_verified_amount,
            CASE v_case_type
                WHEN 'LATE_PAYMENT_COURSE_ARCHIVED' THEN 'Verified payment received for an order cancelled because the course was archived. No access was granted; refund or reconcile.'
                WHEN 'DUPLICATE_PAYMENT_EXISTING_ACCESS' THEN 'Verified payment received after the order expired; the student already has access from another order. No second entitlement was created; refund or reconcile.'
                WHEN 'LATE_PAYMENT_EXPIRED_ORDER' THEN 'Verified payment received after the pending order expired. No access was granted; refund or reconcile.'
                ELSE 'Verified payment received for a cancelled order. No access was granted; refund or reconcile.' END,
            v_access_enrollment_id,
            jsonb_build_object('orderNumber', v_order.order_number, 'orderStatus', v_order.status,
                               'lateReason', v_late_reason, 'orderCreatedAt', v_order.created_at,
                               'orderExpiresAt', COALESCE(v_order.expires_at, v_order.created_at + commerce.pending_order_ttl()),
                               'cancelledAt', v_order.cancelled_at, 'studentHadAccess', v_has_access)
        ) ON CONFLICT (gateway_payment_id) DO NOTHING;

        INSERT INTO commerce.payment_events (order_id, payment_attempt_id, payment_id, event_type, severity, source, payload, created_at)
        VALUES (p_order_id, p_payment_attempt_id, v_payment_id, 'LATE_PAYMENT_RECORDED', 'WARN', 'SETTLEMENT',
                jsonb_build_object('caseType', v_case_type, 'lateReason', v_late_reason,
                                   'gatewayPaymentId', p_gateway_payment_id, 'amount', p_verified_amount), NOW());

        RETURN QUERY SELECT FALSE, 'LATE_PAYMENT_RECORDED'::VARCHAR(32), v_payment_id, NULL::UUID;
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
        ELSIF v_existing_enrollment.access_state IN ('ACTIVE', 'PROVISIONED') THEN
            -- R4: a second successful payment for access the student already has is a duplicate
            -- payment. No second entitlement; flag for refund / reconciliation.
            INSERT INTO commerce.payment_reconciliation_cases (
                case_type, order_id, payment_id, payment_attempt_id, gateway_payment_id, user_id, course_id,
                amount, reason, existing_enrollment_id, context
            ) VALUES (
                'DUPLICATE_PAYMENT_EXISTING_ACCESS', p_order_id, v_payment_id, p_payment_attempt_id, p_gateway_payment_id,
                v_order.user_id, v_order.course_id, p_verified_amount,
                'Verified payment for a course the student already has access to. No second entitlement was created; refund or reconcile.',
                v_existing_enrollment.id,
                jsonb_build_object('orderNumber', v_order.order_number, 'orderStatus', 'PAID', 'studentHadAccess', TRUE)
            ) ON CONFLICT (gateway_payment_id) DO NOTHING;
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
