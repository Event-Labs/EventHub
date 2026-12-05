-- Migration: Event Rescheduling (Single Session, Multiple Sessions, All Sessions)
-- Idempotent upgrade adding rescheduling request tracking, per-session items with active locks,
-- per-ticket customer responses, and refund linkage without modifying existing data.

ALTER TYPE session_status_enum ADD VALUE IF NOT EXISTS 'POSTPONED';

CREATE TABLE IF NOT EXISTS event_reschedule_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id UUID NOT NULL REFERENCES events(id),
  organizer_id UUID NOT NULL REFERENCES organizers(id),
  requested_by UUID NOT NULL REFERENCES users(id),
  scope VARCHAR(32) NOT NULL CHECK (scope IN ('ALL_SESSIONS', 'SINGLE_SESSION', 'MULTIPLE_SESSIONS')),
  status VARCHAR(40) NOT NULL DEFAULT 'PENDING_REVIEW'
    CHECK (status IN ('PENDING_REVIEW', 'REJECTED', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED')),
  reason_code VARCHAR(64) NOT NULL,
  reason_note TEXT NOT NULL,
  commitment_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  commitment_accepted_at TIMESTAMPTZ,
  response_deadline TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  admin_note TEXT,
  affected_sessions_count INT NOT NULL DEFAULT 0,
  affected_tickets_count INT NOT NULL DEFAULT 0,
  affected_orders_count INT NOT NULL DEFAULT 0,
  affected_customers_count INT NOT NULL DEFAULT 0,
  previous_event_start_time TIMESTAMPTZ,
  previous_event_end_time TIMESTAMPTZ,
  new_event_start_time TIMESTAMPTZ,
  new_event_end_time TIMESTAMPTZ,
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reschedule_requests_event
  ON event_reschedule_requests(event_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reschedule_requests_status
  ON event_reschedule_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reschedule_requests_organizer
  ON event_reschedule_requests(organizer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS event_reschedule_session_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reschedule_request_id UUID NOT NULL REFERENCES event_reschedule_requests(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id),
  event_session_id UUID NOT NULL REFERENCES event_sessions(id),
  session_name VARCHAR(255),
  old_start_time TIMESTAMPTZ NOT NULL,
  old_end_time TIMESTAMPTZ NOT NULL,
  old_checkin_start_time TIMESTAMPTZ,
  new_start_time TIMESTAMPTZ NOT NULL,
  new_end_time TIMESTAMPTZ NOT NULL,
  new_checkin_start_time TIMESTAMPTZ,
  venue_changed BOOLEAN NOT NULL DEFAULT FALSE,
  old_venue_id UUID REFERENCES venues(id),
  new_venue_id UUID REFERENCES venues(id),
  old_seat_map_id UUID REFERENCES seat_maps(id),
  new_seat_map_id UUID REFERENCES seat_maps(id),
  seat_compatibility JSONB NOT NULL DEFAULT '{}'::jsonb,
  previous_session_status VARCHAR(40),
  previous_sales_paused BOOLEAN NOT NULL DEFAULT FALSE,
  affected_tickets_count INT NOT NULL DEFAULT 0,
  affected_orders_count INT NOT NULL DEFAULT 0,
  affected_customers_count INT NOT NULL DEFAULT 0,
  is_active_lock BOOLEAN NOT NULL DEFAULT TRUE,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reschedule_session_items_req
  ON event_reschedule_session_items(reschedule_request_id);

CREATE INDEX IF NOT EXISTS idx_reschedule_session_items_session
  ON event_reschedule_session_items(event_session_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reschedule_active_session_lock
  ON event_reschedule_session_items(event_session_id)
  WHERE is_active_lock = TRUE;

CREATE TABLE IF NOT EXISTS event_reschedule_ticket_responses (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reschedule_request_id UUID NOT NULL REFERENCES event_reschedule_requests(id) ON DELETE CASCADE,
  reschedule_session_item_id UUID NOT NULL REFERENCES event_reschedule_session_items(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id),
  event_session_id UUID NOT NULL REFERENCES event_sessions(id),
  order_id UUID NOT NULL REFERENCES orders(id),
  ticket_id UUID NOT NULL REFERENCES tickets(id),
  customer_id UUID REFERENCES users(id),
  customer_email VARCHAR(255),
  response_status VARCHAR(40) NOT NULL DEFAULT 'PENDING'
    CHECK (response_status IN ('PENDING', 'ACCEPTED', 'REFUND_REQUESTED', 'EXPIRED')),
  notified_at TIMESTAMPTZ,
  notification_id UUID,
  reminder_sent_at TIMESTAMPTZ,
  response_deadline TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  responded_by UUID REFERENCES users(id),
  refund_request_id UUID REFERENCES refund_requests(id),
  seat_change_required BOOLEAN NOT NULL DEFAULT FALSE,
  seat_option JSONB,
  confirmed_session_seat_id UUID REFERENCES session_seats(id),
  customer_note TEXT,
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (reschedule_request_id, ticket_id)
);

CREATE INDEX IF NOT EXISTS idx_reschedule_ticket_resp_customer
  ON event_reschedule_ticket_responses(customer_id, response_status);

CREATE INDEX IF NOT EXISTS idx_reschedule_ticket_resp_ticket
  ON event_reschedule_ticket_responses(ticket_id);

CREATE INDEX IF NOT EXISTS idx_reschedule_ticket_resp_req
  ON event_reschedule_ticket_responses(reschedule_request_id, response_status);

ALTER TABLE refund_requests
  ADD COLUMN IF NOT EXISTS reschedule_request_id UUID REFERENCES event_reschedule_requests(id),
  ADD COLUMN IF NOT EXISTS refund_origin VARCHAR(40) NOT NULL DEFAULT 'CUSTOMER_STANDARD';

CREATE INDEX IF NOT EXISTS idx_refund_requests_reschedule
  ON refund_requests(reschedule_request_id)
  WHERE reschedule_request_id IS NOT NULL;
