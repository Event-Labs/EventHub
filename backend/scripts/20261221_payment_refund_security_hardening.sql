-- Migration: 20261221_payment_refund_security_hardening.sql
-- Description (Zero-New-Table Design):
--   1. Fix Shared Static Egress IP (drop UNIQUE(egress_ip), keep UNIQUE(organizer_id), add verification metadata)
--   2. Add payment channel versioning & verification levels + key_version_history JSONB on organizer_payment_channels
--   3. Add refund_requests state/origin/amount constraints, partial unique indexes, nullable customer_id,
--      and inline payout snapshot / attempt tracking columns on refund_requests
--   4. Add JSONB lookup/retry indexes on existing security_activity_logs and notifications tables

BEGIN;

-- ============================================================================
-- 1. organizer_egress_gateways: Shared Static Egress IP support
-- ============================================================================
ALTER TABLE organizer_egress_gateways
  DROP CONSTRAINT IF EXISTS uq_organizer_egress_ip;

-- Dynamically drop any standalone unique index on (egress_ip)
DO $$
DECLARE
  idx_record RECORD;
BEGIN
  FOR idx_record IN
    SELECT i.relname AS index_name
    FROM pg_class t
    JOIN pg_index ix ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
    WHERE t.relname = 'organizer_egress_gateways'
      AND ix.indisunique = true
      AND ix.indisprimary = false
      AND array_length(ix.indkey, 1) = 1
      AND a.attname = 'egress_ip'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', idx_record.index_name);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_organizer_egress_ip
  ON organizer_egress_gateways(egress_ip);

ALTER TABLE organizer_egress_gateways
  ADD COLUMN IF NOT EXISTS egress_mode VARCHAR(30) DEFAULT 'STATIC_PROXY',
  ADD COLUMN IF NOT EXISTS expected_egress_ip VARCHAR(45),
  ADD COLUMN IF NOT EXISTS last_verified_ip VARCHAR(45),
  ADD COLUMN IF NOT EXISTS payos_whitelist_status VARCHAR(40) DEFAULT 'UNKNOWN_UNTIL_PAYOS_CHECK',
  ADD COLUMN IF NOT EXISTS last_error_code VARCHAR(60);

-- ============================================================================
-- 2. organizer_payment_channels (inline key_version_history) & payment_orders
-- ============================================================================
ALTER TABLE organizer_payment_channels
  ADD COLUMN IF NOT EXISTS config_version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS payout_config_version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS payout_verification_level VARCHAR(40) NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS bank_verification_level VARCHAR(40) NOT NULL DEFAULT 'DECLARED',
  ADD COLUMN IF NOT EXISTS bank_kyc_match_status VARCHAR(40) DEFAULT 'UNAVAILABLE',
  ADD COLUMN IF NOT EXISTS bank_kyc_match_note TEXT,
  ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS key_version_history JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Backfill initial key_version_history for existing configured channels (idempotent)
UPDATE organizer_payment_channels
SET key_version_history = (
  COALESCE(
    CASE
      WHEN client_id IS NOT NULL AND api_key_encrypted IS NOT NULL AND checksum_key_encrypted IS NOT NULL THEN
        jsonb_build_array(jsonb_build_object(
          'channel_type', 'INBOUND',
          'version', COALESCE(config_version, 1),
          'client_id', client_id,
          'api_key_encrypted', api_key_encrypted,
          'checksum_key_encrypted', checksum_key_encrypted,
          'status', CASE WHEN status = 'DISABLED' THEN 'REVOKED' ELSE 'ACTIVE' END,
          'created_at', COALESCE(updated_at, created_at, NOW()),
          'superseded_at', NULL
        ))
      ELSE '[]'::jsonb
    END,
    '[]'::jsonb
  ) ||
  COALESCE(
    CASE
      WHEN payout_client_id IS NOT NULL AND payout_api_key_encrypted IS NOT NULL AND payout_checksum_key_encrypted IS NOT NULL THEN
        jsonb_build_array(jsonb_build_object(
          'channel_type', 'PAYOUT',
          'version', COALESCE(payout_config_version, 1),
          'client_id', payout_client_id,
          'api_key_encrypted', payout_api_key_encrypted,
          'checksum_key_encrypted', payout_checksum_key_encrypted,
          'status', 'ACTIVE',
          'created_at', COALESCE(updated_at, created_at, NOW()),
          'superseded_at', NULL
        ))
      ELSE '[]'::jsonb
    END,
    '[]'::jsonb
  )
)
WHERE key_version_history = '[]'::jsonb
  AND (
    (client_id IS NOT NULL AND api_key_encrypted IS NOT NULL AND checksum_key_encrypted IS NOT NULL)
    OR (payout_client_id IS NOT NULL AND payout_api_key_encrypted IS NOT NULL AND payout_checksum_key_encrypted IS NOT NULL)
  );

ALTER TABLE payment_orders
  ADD COLUMN IF NOT EXISTS payment_channel_version INT,
  ADD COLUMN IF NOT EXISTS payer_bank_id VARCHAR(50),
  ADD COLUMN IF NOT EXISTS payer_account_number TEXT,
  ADD COLUMN IF NOT EXISTS payer_account_name TEXT;

ALTER TABLE payment_orders
  ALTER COLUMN payer_account_number TYPE TEXT,
  ALTER COLUMN payer_account_name TYPE TEXT;

-- ============================================================================
-- 3. refund_requests (inline payout snapshot & attempt tracking) & orders
-- ============================================================================
ALTER TABLE refund_requests
  ADD COLUMN IF NOT EXISTS customer_confirmed_bank_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auto_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconcile_note TEXT,
  ADD COLUMN IF NOT EXISTS active_payout_attempt_number INT,
  ADD COLUMN IF NOT EXISTS active_payout_reference_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS active_payout_idempotency_key VARCHAR(100),
  ADD COLUMN IF NOT EXISTS active_payout_provider_id VARCHAR(150),
  ADD COLUMN IF NOT EXISTS active_payout_status VARCHAR(30),
  ADD COLUMN IF NOT EXISTS payout_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS payout_attempts_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reconcile_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_reconcile_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS needs_manual_review BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE refund_requests
  ALTER COLUMN customer_id DROP NOT NULL;

-- Normalize legacy phantom status REFUND_PROCESSING -> PROCESSING
UPDATE refund_requests
SET status = 'PROCESSING', updated_at = NOW()
WHERE status = 'REFUND_PROCESSING';

-- Normalize any legacy unknown refund_origin values safely
UPDATE refund_requests
SET refund_origin = 'CUSTOMER_STANDARD'
WHERE refund_origin IS NULL
   OR refund_origin NOT IN ('CUSTOMER_STANDARD', 'EVENT_RESCHEDULED', 'EVENT_CANCELLED', 'LATE_PAYMENT', 'PAID_AFTER_EXPIRY');

ALTER TABLE refund_requests
  DROP CONSTRAINT IF EXISTS chk_refund_requests_status;
ALTER TABLE refund_requests
  ADD CONSTRAINT chk_refund_requests_status CHECK (
    status IN (
      'PENDING',
      'APPROVED',
      'AWAITING_BANK_INFO',
      'PROCESSING',
      'SUBMITTED',
      'RECONCILING',
      'REFUNDED',
      'FAILED',
      'REJECTED'
    )
  ) NOT VALID;

ALTER TABLE refund_requests
  DROP CONSTRAINT IF EXISTS chk_refund_requests_origin;
ALTER TABLE refund_requests
  ADD CONSTRAINT chk_refund_requests_origin CHECK (
    refund_origin IN (
      'CUSTOMER_STANDARD',
      'EVENT_RESCHEDULED',
      'EVENT_CANCELLED',
      'LATE_PAYMENT',
      'PAID_AFTER_EXPIRY'
    )
  ) NOT VALID;

ALTER TABLE refund_requests
  DROP CONSTRAINT IF EXISTS chk_refund_requests_amount_non_negative;
ALTER TABLE refund_requests
  ADD CONSTRAINT chk_refund_requests_amount_non_negative CHECK (
    refund_amount >= 0
  ) NOT VALID;

ALTER TABLE refund_requests
  DROP CONSTRAINT IF EXISTS chk_refund_requests_active_payout_status;
ALTER TABLE refund_requests
  ADD CONSTRAINT chk_refund_requests_active_payout_status CHECK (
    active_payout_status IS NULL
    OR active_payout_status IN ('PREPARED', 'PROCESSING', 'SUBMITTED', 'RECONCILING', 'COMPLETED', 'FAILED')
  ) NOT VALID;

CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_active_per_ticket
  ON refund_requests(ticket_id)
  WHERE ticket_id IS NOT NULL AND status NOT IN ('REJECTED', 'FAILED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_active_per_order
  ON refund_requests(order_id)
  WHERE ticket_id IS NULL AND status NOT IN ('REJECTED', 'FAILED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_requests_active_reference_id
  ON refund_requests(active_payout_reference_id)
  WHERE active_payout_reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_requests_active_idempotency_key
  ON refund_requests(active_payout_idempotency_key)
  WHERE active_payout_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_refund_requests_payout_reconcile
  ON refund_requests(active_payout_status, next_reconcile_at)
  WHERE needs_manual_review = FALSE
    AND active_payout_status IN ('PREPARED', 'PROCESSING', 'SUBMITTED', 'RECONCILING');

CREATE INDEX IF NOT EXISTS idx_refund_requests_provider_payout_id
  ON refund_requests(active_payout_provider_id)
  WHERE active_payout_provider_id IS NOT NULL;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS chk_orders_refunded_amount_valid;
ALTER TABLE orders
  ADD CONSTRAINT chk_orders_refunded_amount_valid CHECK (
    COALESCE(refunded_amount, 0) >= 0 AND COALESCE(refunded_amount, 0) <= total_amount
  ) NOT VALID;

-- ============================================================================
-- 4. Indexes on existing security_activity_logs & notifications (0 new tables)
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.security_activity_logs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_security_logs_payment_org
      ON security_activity_logs ((details->>'organizer_id'), created_at DESC)
      WHERE details->>'organizer_id' IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_security_logs_payment_refund
      ON security_activity_logs ((details->>'refund_id'), created_at DESC)
      WHERE details->>'refund_id' IS NOT NULL;
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    DROP INDEX IF EXISTS idx_notifications_security_email_pending;
    DROP INDEX IF EXISTS uq_notifications_security_dedupe;

    CREATE INDEX IF NOT EXISTS idx_notifications_security_email_pending
      ON notifications ((metadata->'email_delivery'->>'next_retry_at'))
      WHERE type = 'SYSTEM'
        AND metadata->>'alert_kind' = 'SECURITY_ALERT'
        AND metadata->'email_delivery'->>'status' = 'PENDING';

    CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_security_dedupe
      ON notifications ((metadata->'email_delivery'->>'dedupe_key'))
      WHERE type = 'SYSTEM'
        AND metadata->>'alert_kind' = 'SECURITY_ALERT'
        AND metadata->'email_delivery'->>'dedupe_key' IS NOT NULL;
  END IF;
END $$;

COMMIT;
