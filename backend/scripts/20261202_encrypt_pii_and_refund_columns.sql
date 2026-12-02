-- Migration: Expand PII and Refund Bank Account columns to TEXT for AES-256-GCM (fieldCrypto) ciphertexts
-- Date: 2026-12-02

BEGIN;

ALTER TABLE IF EXISTS refund_requests
  ALTER COLUMN bank_account_number TYPE TEXT;

ALTER TABLE IF EXISTS organizer_requests
  ALTER COLUMN individual_identity_number TYPE TEXT;

ALTER TABLE IF EXISTS organizers
  ALTER COLUMN individual_identity_number TYPE TEXT;

COMMIT;

