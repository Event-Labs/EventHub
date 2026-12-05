-- Down Migration: Rollback Event Rescheduling tables and columns
-- Note: PostgreSQL does not support dropping enum values easily without recreating the type,
-- so 'POSTPONED' remains harmlessly in session_status_enum if unused.

DROP INDEX IF EXISTS idx_refund_requests_reschedule;
ALTER TABLE refund_requests
  DROP COLUMN IF EXISTS refund_origin,
  DROP COLUMN IF EXISTS reschedule_request_id;

DROP TABLE IF EXISTS event_reschedule_ticket_responses;
DROP INDEX IF EXISTS uq_reschedule_active_session_lock;
DROP TABLE IF EXISTS event_reschedule_session_items;
DROP TABLE IF EXISTS event_reschedule_requests;
