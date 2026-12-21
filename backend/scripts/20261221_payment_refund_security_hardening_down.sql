-- Rollback: 20261221_payment_refund_security_hardening_down.sql
-- Safe rollback for Zero-New-Table migration, preserving existing data where possible.

BEGIN;

DROP INDEX IF EXISTS uq_notifications_security_dedupe;
DROP INDEX IF EXISTS idx_notifications_security_email_pending;
DROP INDEX IF EXISTS idx_security_logs_payment_org;
DROP INDEX IF EXISTS idx_security_logs_payment_refund;

DROP INDEX IF EXISTS idx_refund_requests_provider_payout_id;
DROP INDEX IF EXISTS idx_refund_requests_payout_reconcile;
DROP INDEX IF EXISTS uq_refund_requests_active_idempotency_key;
DROP INDEX IF EXISTS uq_refund_requests_active_reference_id;
DROP INDEX IF EXISTS uq_refund_active_per_ticket;
DROP INDEX IF EXISTS uq_refund_active_per_order;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS chk_orders_refunded_amount_valid;

ALTER TABLE refund_requests
  DROP CONSTRAINT IF EXISTS chk_refund_requests_active_payout_status,
  DROP CONSTRAINT IF EXISTS chk_refund_requests_status,
  DROP CONSTRAINT IF EXISTS chk_refund_requests_origin,
  DROP CONSTRAINT IF EXISTS chk_refund_requests_amount_non_negative;

ALTER TABLE refund_requests
  DROP COLUMN IF EXISTS reconcile_note,
  DROP COLUMN IF EXISTS active_payout_attempt_number,
  DROP COLUMN IF EXISTS active_payout_reference_id,
  DROP COLUMN IF EXISTS active_payout_idempotency_key,
  DROP COLUMN IF EXISTS active_payout_provider_id,
  DROP COLUMN IF EXISTS active_payout_status,
  DROP COLUMN IF EXISTS payout_snapshot,
  DROP COLUMN IF EXISTS payout_attempts_history,
  DROP COLUMN IF EXISTS reconcile_attempts,
  DROP COLUMN IF EXISTS next_reconcile_at,
  DROP COLUMN IF EXISTS needs_manual_review;

ALTER TABLE payment_orders
  DROP COLUMN IF EXISTS payment_channel_version;

ALTER TABLE organizer_payment_channels
  DROP COLUMN IF EXISTS config_version,
  DROP COLUMN IF EXISTS payout_config_version,
  DROP COLUMN IF EXISTS payout_verification_level,
  DROP COLUMN IF EXISTS bank_verification_level,
  DROP COLUMN IF EXISTS bank_kyc_match_status,
  DROP COLUMN IF EXISTS bank_kyc_match_note,
  DROP COLUMN IF EXISTS disabled_at,
  DROP COLUMN IF EXISTS key_version_history;

DROP INDEX IF EXISTS idx_organizer_egress_ip;

ALTER TABLE organizer_egress_gateways
  DROP COLUMN IF EXISTS egress_mode,
  DROP COLUMN IF EXISTS expected_egress_ip,
  DROP COLUMN IF EXISTS last_verified_ip,
  DROP COLUMN IF EXISTS payos_whitelist_status,
  DROP COLUMN IF EXISTS last_error_code;

COMMIT;
