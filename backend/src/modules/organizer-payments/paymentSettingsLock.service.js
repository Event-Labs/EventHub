'use strict';
const db = require('../../infrastructure/database/db.client');

const OPEN_REFUND_STATUSES = [
  'PENDING',
  'APPROVED',
  'AWAITING_BANK_INFO',
  'PROCESSING',
  'SUBMITTED',
  'RECONCILING',
];

const IN_FLIGHT_PAYOUT_STATUSES = [
  'PREPARED',
  'PROCESSING',
  'SUBMITTED',
  'RECONCILING',
];

/**
 * Serializes Payment Settings mutations with event submit/approve/publish and paid checkout
 * for the same organizer across multiple backend instances.
 */
async function acquireOrganizerPaymentConfigLock(client, organizerId) {
  if (!client || !organizerId) return;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('org_pay_cfg:' || $1::text))`, [
    String(organizerId),
  ]);
}

/**
 * Evaluates Level 2 ("Kiểm soát chặt vừa") restrictions for an organizer.
 * Free events (0đ) and DRAFT events do not lock settings unless there are open financial obligations.
 */
async function evaluatePaymentSettingsRestrictions(organizerId, client = db) {
  if (!organizerId) {
    return {
      has_blocking_paid_events: false,
      blocking_events: [],
      open_payments_count: 0,
      open_refunds_count: 0,
      in_flight_payouts_count: 0,
      inbound_identity_locked: false,
      inbound_key_rotation_allowed: true,
      disable_channel_allowed: true,
      emergency_freeze_allowed: true,
      payout_first_setup_allowed: true,
      payout_identity_locked: false,
      reasons: [],
      guidance: null,
    };
  }

  const [eventsRes, paymentsRes, refundsRes] = await Promise.all([
    client.query(
      `SELECT e.id, e.title, e.status, e.approval_status,
              COALESCE(
                (SELECT MAX(es.end_time) FROM event_sessions es WHERE es.event_id = e.id AND es.status <> 'CANCELLED'),
                e.end_time
              ) AS effective_end_time
       FROM events e
       WHERE e.organizer_id = $1
         AND e.deleted_at IS NULL
         AND (
           e.status IN ('PENDING_REVIEW', 'APPROVED', 'PUBLISHED')
           OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')
         )
         AND COALESCE(
           (SELECT MAX(es.end_time) FROM event_sessions es WHERE es.event_id = e.id AND es.status <> 'CANCELLED'),
           e.end_time
         ) > NOW()
         AND EXISTS (
           SELECT 1
           FROM event_sessions es2
           JOIN ticket_types tt2 ON tt2.event_session_id = es2.id
           WHERE es2.event_id = e.id
             AND COALESCE(tt2.price, 0) > 0
         )
       ORDER BY effective_end_time ASC
       LIMIT 10`,
      [organizerId]
    ),
    client.query(
      `SELECT COUNT(*)::int AS cnt
       FROM payment_orders po
       JOIN orders o ON o.id = po.order_id
       WHERE o.organizer_id = $1
         AND COALESCE(o.total_amount, 0) > 0
         AND COALESCE(po.payment_owner_type, 'ORGANIZER') = 'ORGANIZER'
         AND po.status = 'PENDING'`,
      [organizerId]
    ),
    client.query(
      `SELECT
         COUNT(*)::int AS open_refunds_count,
         COUNT(*) FILTER (
           WHERE rr.status IN ('PROCESSING', 'SUBMITTED', 'RECONCILING')
              OR COALESCE(rr.active_payout_status, '') = ANY($2::varchar[])
         )::int AS in_flight_payouts_count
       FROM refund_requests rr
       WHERE (
         rr.organizer_id = $1
         OR EXISTS (SELECT 1 FROM events e WHERE e.id = rr.event_id AND e.organizer_id = $1)
       )
         AND (
           rr.status = ANY($3::varchar[])
           OR COALESCE(rr.active_payout_status, '') = ANY($2::varchar[])
         )`,
      [organizerId, IN_FLIGHT_PAYOUT_STATUSES, OPEN_REFUND_STATUSES]
    ),
  ]);

  const blockingEvents = eventsRes.rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    approval_status: r.approval_status,
    end_time: r.effective_end_time,
  }));
  const hasBlockingPaidEvents = blockingEvents.length > 0;
  const openPaymentsCount = Number(paymentsRes.rows[0]?.cnt || 0);
  const openRefundsCount = Number(refundsRes.rows[0]?.open_refunds_count || 0);
  const inFlightPayoutsCount = Number(refundsRes.rows[0]?.in_flight_payouts_count || 0);

  const inboundIdentityLocked = hasBlockingPaidEvents || openPaymentsCount > 0 || openRefundsCount > 0;
  const payoutIdentityLocked = openRefundsCount > 0 || inFlightPayoutsCount > 0;

  const reasons = [];
  if (hasBlockingPaidEvents) {
    const names = blockingEvents.slice(0, 3).map((e) => `"${e.title}"`).join(', ');
    reasons.push(
      `Bạn đang có ${blockingEvents.length} sự kiện có phí chưa kết thúc ở trạng thái chờ duyệt/đã duyệt/đang mở bán (${names}).`
    );
  }
  if (openPaymentsCount > 0) {
    reasons.push(`Hiện còn ${openPaymentsCount} giao dịch thanh toán đang chờ xử lý (PENDING).`);
  }
  if (openRefundsCount > 0) {
    reasons.push(`Hiện còn ${openRefundsCount} yêu cầu/nghĩa vụ hoàn tiền chưa hoàn tất.`);
  }

  const guidance = inboundIdentityLocked
    ? 'Bạn vẫn có thể xoay vòng API Key & Checksum Key cho cùng Client ID, thiết lập Kênh chi lần đầu, hoặc dùng "Tạm khóa khẩn cấp" nếu nghi ngờ lộ khóa. Chỉ có thể đổi Client ID, thông tin ngân hàng hoặc vô hiệu hóa kênh sau khi các sự kiện có phí đã kết thúc và mọi thanh toán/hoàn tiền đã tất toán.'
    : null;

  return {
    has_blocking_paid_events: hasBlockingPaidEvents,
    blocking_events: blockingEvents,
    open_payments_count: openPaymentsCount,
    open_refunds_count: openRefundsCount,
    in_flight_payouts_count: inFlightPayoutsCount,
    inbound_identity_locked: inboundIdentityLocked,
    inbound_key_rotation_allowed: true,
    disable_channel_allowed: !inboundIdentityLocked,
    emergency_freeze_allowed: true,
    payout_first_setup_allowed: true,
    payout_identity_locked: payoutIdentityLocked,
    reasons,
    guidance,
  };
}

module.exports = {
  acquireOrganizerPaymentConfigLock,
  evaluatePaymentSettingsRestrictions,
};
