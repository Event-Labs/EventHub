BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE refund_requests DROP CONSTRAINT IF EXISTS chk_refund_requests_status;
ALTER TABLE refund_requests ADD CONSTRAINT chk_refund_requests_status CHECK (
  status IN ('PENDING','APPROVED','AWAITING_BANK_INFO','PROCESSING','SUBMITTED',
             'RECONCILING','REFUNDED','FAILED','REJECTED','CANCELLED')
) NOT VALID;

DROP INDEX IF EXISTS uq_refund_active_per_ticket;
DROP INDEX IF EXISTS uq_refund_active_per_order;
CREATE UNIQUE INDEX uq_refund_active_per_ticket ON refund_requests(ticket_id)
  WHERE ticket_id IS NOT NULL AND status NOT IN ('REJECTED', 'FAILED', 'CANCELLED');
CREATE UNIQUE INDEX uq_refund_active_per_order ON refund_requests(order_id)
  WHERE ticket_id IS NULL AND status NOT IN ('REJECTED', 'FAILED', 'CANCELLED');
COMMIT;
