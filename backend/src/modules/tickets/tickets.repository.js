const db = require('../../infrastructure/database/db.client');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const subscriptionGuard = require('../organizer-subscriptions/subscriptionGuard.service');
const { COMPLETED_ORDER_STATUSES } = require('../orders/orders.constants');

const STAFF_TICKET_SELECT = `
  SELECT
    t.id,
    t.ticket_code,
    t.qr_code,
    t.status,
    t.attendee_name,
    t.attendee_email,
    t.created_at,
    t.checked_in_at,
    t.checked_in_by,
    t.checked_in_device_id,
    t.checked_in_gate_id,
    COALESCE(checked_gate.name, t.checked_in_gate, dev_gate.name, dev.assigned_gate) AS checked_in_gate,
    t.checkin_method,
    e.id AS event_id,
    e.title AS event_title,
    e.slug AS event_slug,
    e.status AS event_status,
    e.start_time AS event_start_time,
    e.end_time AS event_end_time,
    es.id AS event_session_id,
    es.session_name,
    es.status AS session_status,
    es.start_time AS session_start_time,
    es.end_time AS session_end_time,
    es.checkin_start_time,
    tt.id AS ticket_type_id,
    tt.name AS ticket_type_name,
    tt.price AS ticket_type_price,
    o.id AS order_id,
    o.order_code,
    o.status AS order_status,
    COALESCE(o.buyer_name, buyer_user.full_name) AS buyer_name,
    COALESCE(o.buyer_email, buyer_user.email) AS buyer_email,
    COALESCE(o.buyer_phone, buyer_user.phone) AS buyer_phone,
    checker.id AS checked_in_by_id,
    checker.full_name AS checked_in_by_name,
    checker.email AS checked_in_by_email,
    COALESCE(dev.name, dev.mac_address) AS checked_in_device_name,
    dev.mac_address AS checked_in_device_mac,
    ss.id AS session_seat_id,
    ss.status AS session_seat_status,
    s.id AS seat_id,
    s.row_label,
    s.seat_number,
    EXISTS (
      SELECT 1
      FROM event_reschedule_ticket_responses rtr
      JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
      WHERE rtr.ticket_id = t.id
        AND rtr.response_status = 'PENDING'
        AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
    ) AS has_pending_reschedule_response
  FROM tickets t
  JOIN order_items oi ON oi.id = t.order_item_id
  JOIN orders o ON o.id = oi.order_id
  LEFT JOIN users buyer_user ON buyer_user.id = o.user_id
  JOIN events e ON e.id = t.event_id
  JOIN event_sessions es ON es.id = t.event_session_id
  JOIN ticket_types tt ON tt.id = t.ticket_type_id
  LEFT JOIN users checker ON checker.id = t.checked_in_by
  LEFT JOIN checkin_devices dev ON dev.id = t.checked_in_device_id
  LEFT JOIN event_gates dev_gate ON dev_gate.id = dev.assigned_gate_id
  LEFT JOIN event_gates checked_gate ON checked_gate.id = t.checked_in_gate_id
  LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
  LEFT JOIN seats s ON s.id = ss.seat_id
`;

class TicketsRepository {
  async ensureRequireAttendeeInfoColumn(client = db) {
    if (this._requireAttendeeInfoChecked) return;
    await client.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS require_attendee_info BOOLEAN NOT NULL DEFAULT FALSE');
    this._requireAttendeeInfoChecked = true;
  }

  async findTicketsByUserId(userId, filters = {}) {
    await this.ensureRequireAttendeeInfoColumn();
    const params = [userId];
    let statusFilter = '';

    if (filters.status) {
      params.push(filters.status);
      statusFilter = `AND t.status = $${params.length}`;
    }

    const { rows } = await db.query(
      `
      SELECT
        t.id,
        t.ticket_code,
        t.qr_code,
        t.status,
        t.attendee_name,
        t.attendee_email,
        t.refund_policy_snapshot,
        t.created_at,
        t.checked_in_at,
        t.ticket_source,
        t.original_price,
        t.discount_allocated,
        t.payable_price,
        oi.id AS order_item_id,
        oi.quantity AS order_item_quantity,
        oi.unit_price AS order_item_unit_price,
        oi.final_price AS order_item_final_price,
        oi.session_seat_id AS order_item_session_seat_id,
        e.id AS event_id,
        e.status AS event_status,
        e.title AS event_title,
        e.slug AS event_slug,
        e.short_description AS event_short_description,
        e.start_time AS event_start_time,
        e.end_time AS event_end_time,
        e.thumbnail_url AS event_thumbnail_url,
        e.banner_url AS event_banner_url,
        e.require_attendee_info,
        e.refund_policy AS event_refund_policy,
        es.id AS event_session_id,
        es.session_name,
        es.status AS session_status,
        es.start_time AS session_start_time,
        es.end_time AS session_end_time,
        es.checkin_start_time,
        v.id AS venue_id,
        v.name AS venue_name,
        v.address_line AS venue_address,
        v.city AS venue_city,
        v.district AS venue_district,
        v.ward AS venue_ward,
        tt.id AS ticket_type_id,
        tt.name AS ticket_type_name,
        tt.price AS ticket_type_price,
        ss.id AS session_seat_id,
        ss.status AS session_seat_status,
        s.id AS seat_id,
        s.seat_map_id,
        s.row_label,
        s.seat_number,
        s.x_position,
        s.y_position,
        s.is_disabled,
        o.id AS order_id,
        o.order_code,
        o.status AS order_status,
        o.buyer_name,
        o.buyer_email,
        o.subtotal AS order_subtotal,
        o.discount_amount AS order_discount_amount,
        o.platform_fee AS order_platform_fee,
        o.total_amount,
        o.created_at AS order_created_at,
        resched_resp.reschedule_response,
        resched_hist.reschedule_history
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      JOIN events e ON e.id = t.event_id
      JOIN event_sessions es ON es.id = t.event_session_id
      JOIN venues v ON v.id = es.venue_id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
      LEFT JOIN seats s ON s.id = ss.seat_id
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'id', rtr.id,
          'reschedule_request_id', rtr.reschedule_request_id,
          'response_status', rtr.response_status,
          'response_deadline', rtr.response_deadline,
          'responded_at', rtr.responded_at,
          'seat_change_required', rtr.seat_change_required,
          'seat_option', rtr.seat_option,
          'reason_code', rr.reason_code,
          'reason_note', rr.reason_note,
          'old_start_time', rsi.old_start_time,
          'old_end_time', rsi.old_end_time,
          'new_start_time', rsi.new_start_time,
          'new_end_time', rsi.new_end_time,
          'old_venue_name', ov.name,
          'new_venue_name', nv.name,
          'refund_request_id', rtr.refund_request_id
        ) AS reschedule_response
        FROM event_reschedule_ticket_responses rtr
        JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
        JOIN event_reschedule_session_items rsi ON rsi.id = rtr.reschedule_session_item_id
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rtr.ticket_id = t.id
        ORDER BY rtr.created_at DESC
        LIMIT 1
      ) resched_resp ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(json_agg(
          json_build_object(
            'id', rsi.id,
            'reschedule_request_id', rsi.reschedule_request_id,
            'request_status', rr.status,
            'reason_code', rr.reason_code,
            'reason_note', rr.reason_note,
            'old_start_time', rsi.old_start_time,
            'old_end_time', rsi.old_end_time,
            'new_start_time', rsi.new_start_time,
            'new_end_time', rsi.new_end_time,
            'old_venue_name', ov.name,
            'new_venue_name', nv.name,
            'applied_at', rsi.applied_at,
            'reviewed_at', rr.reviewed_at
          )
          ORDER BY rsi.created_at DESC
        ), '[]'::json) AS reschedule_history
        FROM event_reschedule_session_items rsi
        JOIN event_reschedule_requests rr ON rr.id = rsi.reschedule_request_id
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rsi.event_session_id = t.event_session_id
          AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED')
      ) resched_hist ON true
      WHERE o.user_id = $1
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
        AND e.deleted_at IS NULL
        ${statusFilter}
      ORDER BY o.created_at DESC, t.created_at DESC
      `,
      params,
    );
    return rows;
  }

  async findTicketByIdAndUserId(ticketId, userId) {
    await this.ensureRequireAttendeeInfoColumn();
    const { rows } = await db.query(
      `
      SELECT
        t.id,
        t.ticket_code,
        t.qr_code,
        t.status,
        t.attendee_name,
        t.attendee_email,
        t.refund_policy_snapshot,
        t.created_at,
        t.checked_in_at,
        t.checked_in_by,
        t.ticket_source,
        t.original_price,
        t.discount_allocated,
        t.payable_price,
        oi.id AS order_item_id,
        oi.quantity AS order_item_quantity,
        oi.unit_price AS order_item_unit_price,
        oi.final_price AS order_item_final_price,
        oi.session_seat_id AS order_item_session_seat_id,
        e.id AS event_id,
        e.status AS event_status,
        e.title AS event_title,
        e.slug AS event_slug,
        e.short_description AS event_short_description,
        e.banner_url AS event_banner_url,
        e.thumbnail_url AS event_thumbnail_url,
        e.require_attendee_info,
        e.refund_policy AS event_refund_policy,
        e.start_time AS event_start_time,
        e.end_time AS event_end_time,
        es.id AS event_session_id,
        es.session_name,
        es.status AS session_status,
        es.start_time AS session_start_time,
        es.end_time AS session_end_time,
        es.checkin_start_time,
        v.id AS venue_id,
        v.name AS venue_name,
        v.address_line AS venue_address,
        v.city AS venue_city,
        v.district AS venue_district,
        v.ward AS venue_ward,
        tt.id AS ticket_type_id,
        tt.name AS ticket_type_name,
        tt.price AS ticket_type_price,
        ss.id AS session_seat_id,
        ss.status AS session_seat_status,
        s.id AS seat_id,
        s.seat_map_id,
        s.row_label,
        s.seat_number,
        s.x_position,
        s.y_position,
        s.is_disabled,
        o.id AS order_id,
        o.order_code,
        o.buyer_name,
        o.buyer_email,
        o.subtotal AS order_subtotal,
        o.discount_amount AS order_discount_amount,
        o.platform_fee AS order_platform_fee,
        o.total_amount,
        o.created_at AS order_created_at,
        p.transaction_code,
        p.payment_method,
        p.provider,
        p.status AS payment_status,
        p.paid_at,
        resched_resp.reschedule_response,
        resched_hist.reschedule_history
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      JOIN events e ON e.id = t.event_id
      JOIN event_sessions es ON es.id = t.event_session_id
      JOIN venues v ON v.id = es.venue_id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
      LEFT JOIN seats s ON s.id = ss.seat_id
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'id', rtr.id,
          'reschedule_request_id', rtr.reschedule_request_id,
          'response_status', rtr.response_status,
          'response_deadline', rtr.response_deadline,
          'responded_at', rtr.responded_at,
          'seat_change_required', rtr.seat_change_required,
          'seat_option', rtr.seat_option,
          'reason_code', rr.reason_code,
          'reason_note', rr.reason_note,
          'old_start_time', rsi.old_start_time,
          'old_end_time', rsi.old_end_time,
          'new_start_time', rsi.new_start_time,
          'new_end_time', rsi.new_end_time,
          'old_venue_name', ov.name,
          'new_venue_name', nv.name,
          'refund_request_id', rtr.refund_request_id
        ) AS reschedule_response
        FROM event_reschedule_ticket_responses rtr
        JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
        JOIN event_reschedule_session_items rsi ON rsi.id = rtr.reschedule_session_item_id
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rtr.ticket_id = t.id
        ORDER BY rtr.created_at DESC
        LIMIT 1
      ) resched_resp ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(json_agg(
          json_build_object(
            'id', rsi.id,
            'reschedule_request_id', rsi.reschedule_request_id,
            'request_status', rr.status,
            'reason_code', rr.reason_code,
            'reason_note', rr.reason_note,
            'old_start_time', rsi.old_start_time,
            'old_end_time', rsi.old_end_time,
            'new_start_time', rsi.new_start_time,
            'new_end_time', rsi.new_end_time,
            'old_venue_name', ov.name,
            'new_venue_name', nv.name,
            'applied_at', rsi.applied_at,
            'reviewed_at', rr.reviewed_at
          )
          ORDER BY rsi.created_at DESC
        ), '[]'::json) AS reschedule_history
        FROM event_reschedule_session_items rsi
        JOIN event_reschedule_requests rr ON rr.id = rsi.reschedule_request_id
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rsi.event_session_id = t.event_session_id
          AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED')
      ) resched_hist ON true
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(po.provider_transaction_id, po.provider_order_code::text) AS transaction_code,
          'CASH'::text AS payment_method,
          po.provider::text AS provider,
          po.status,
          po.paid_at
        FROM payment_orders po
        WHERE po.order_id = o.id
          AND po.status = 'PAID'
        ORDER BY po.paid_at DESC NULLS LAST
        LIMIT 1
      ) p ON true
      WHERE t.id = $1
        AND o.user_id = $2
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
        AND e.deleted_at IS NULL
      ORDER BY p.paid_at DESC NULLS LAST
      LIMIT 1
      `,
      [ticketId, userId],
    );
    return rows[0];
  }

  async searchStaffTickets(staffId, filters = {}) {
    const params = [staffId];
    const conditions = [];

    if (filters.eventId) {
      params.push(filters.eventId);
      conditions.push(`t.event_id = $${params.length}`);
    }

    if (filters.ticketCode) {
      params.push(`%${filters.ticketCode}%`);
      conditions.push(`(t.ticket_code ILIKE $${params.length} OR t.qr_code ILIKE $${params.length})`);
    }

    const nameQuery = filters.buyerName || filters.name || filters.attendeeName;
    if (nameQuery) {
      params.push(`%${nameQuery}%`);
      conditions.push(`(o.buyer_name ILIKE $${params.length} OR t.attendee_name ILIKE $${params.length} OR buyer_user.full_name ILIKE $${params.length})`);
    }

    const emailQuery = filters.buyerEmail || filters.email || filters.attendeeEmail;
    if (emailQuery) {
      params.push(`%${emailQuery}%`);
      conditions.push(`(o.buyer_email ILIKE $${params.length} OR t.attendee_email ILIKE $${params.length} OR buyer_user.email ILIKE $${params.length})`);
    }

    const phoneQuery = filters.buyerPhone || filters.phone;
    if (phoneQuery) {
      params.push(`%${phoneQuery}%`);
      conditions.push(`(o.buyer_phone ILIKE $${params.length} OR buyer_user.phone ILIKE $${params.length})`);
    }

    const { rows } = await db.query(
      `
      ${STAFF_TICKET_SELECT}
      JOIN event_staffs staff_scope
        ON staff_scope.event_id = t.event_id
       AND staff_scope.staff_id = $1
       AND (
         staff_scope.session_ids IS NULL
         OR jsonb_array_length(staff_scope.session_ids) = 0
         OR staff_scope.session_ids @> to_jsonb(t.event_session_id::text)
       )
      WHERE e.deleted_at IS NULL
        AND (
          e.status = 'PUBLISHED'
          OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')
        )
        AND COALESCE(es.checkin_start_time, es.start_time) <= now()
        AND COALESCE(e.end_time, e.start_time) >= now()
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
      ORDER BY es.start_time DESC, t.created_at DESC
      LIMIT 25
      `,
      params,
    );
    return rows;
  }

  async findTicketAccessForStaff(ticketRef, staffId) {
    const params = [ticketRef, staffId];
    const { rows } = await db.query(
      `
      ${STAFF_TICKET_SELECT}
      WHERE e.deleted_at IS NULL
        AND (
          t.id::text = $1
          OR UPPER(t.ticket_code) = UPPER($1)
          OR t.qr_code = $1
        )
      ORDER BY CASE WHEN EXISTS (
        SELECT 1 FROM event_staffs escope
        JOIN events scoped_event ON scoped_event.id = escope.event_id
        WHERE escope.event_id = t.event_id
          AND escope.staff_id = $2
          AND scoped_event.deleted_at IS NULL
          AND (
            scoped_event.status = 'PUBLISHED'
            OR (scoped_event.status = 'COMPLETED' AND scoped_event.approval_status = 'APPROVED')
          )
          AND COALESCE(scoped_event.end_time, scoped_event.start_time) >= now()
          AND (
            escope.session_ids IS NULL
            OR jsonb_array_length(escope.session_ids) = 0
            OR escope.session_ids @> to_jsonb(t.event_session_id::text)
          )
      ) THEN 0 ELSE 1 END
      LIMIT 1
      `,
      params,
    );

    const ticket = rows[0];
    if (!ticket) return null;

    const accessResult = await db.query(
      `
      SELECT 1
      FROM event_staffs es
      JOIN events e ON e.id = es.event_id
      WHERE es.event_id = $1
        AND es.staff_id = $2
        AND e.deleted_at IS NULL
        AND (
          e.status = 'PUBLISHED'
          OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')
        )
        AND COALESCE(e.end_time, e.start_time) >= now()
        AND (
          es.session_ids IS NULL
          OR jsonb_array_length(es.session_ids) = 0
          OR es.session_ids @> to_jsonb($3::text)
        )
      LIMIT 1
      `,
      [ticket.event_id, staffId, ticket.event_session_id],
    );

    return {
      ...ticket,
      has_staff_access: accessResult.rowCount > 0,
    };
  }

  validateTicketCheckInState(lockedTicket) {
    // Section 8.2: Event or Session CANCELLED -> SESSION_CANCELLED (AC-SC-02)
    if (lockedTicket.event_status === 'CANCELLED' || lockedTicket.session_status === 'CANCELLED') {
      return 'SESSION_CANCELLED';
    }

    // Section 8.2: Ticket already USED -> ALREADY_CHECKED_IN
    if (lockedTicket.status === 'USED') {
      return 'ALREADY_CHECKED_IN';
    }

    // Section 8.2: Ticket REFUNDED, CANCELLED, EXPIRED -> TICKET_NOT_VALID
    if (['REFUNDED', 'CANCELLED', 'EXPIRED'].includes(lockedTicket.status)) {
      return 'TICKET_NOT_VALID';
    }

    // Section 8.2: Ticket REFUND_PENDING / REFUND_REQUESTED / REFUND_PROCESSING or open refund -> TICKET_REFUND_IN_PROGRESS
    if (['REFUND_REQUESTED', 'REFUND_PENDING', 'REFUND_PROCESSING'].includes(lockedTicket.status) || lockedTicket.has_open_refund) {
      return 'TICKET_REFUND_IN_PROGRESS';
    }

    if (lockedTicket.status !== 'VALID') {
      return 'TICKET_NOT_VALID';
    }

    // Allow REFUND_REQUESTED on order for sibling VALID tickets in partial-refund orders
    if (![...COMPLETED_ORDER_STATUSES, 'REFUND_REQUESTED'].includes(lockedTicket.order_status)) {
      return 'INVALID_ORDER';
    }

    if (lockedTicket.has_pending_reschedule_response) {
      return 'TICKET_RESCHEDULE_PENDING';
    }

    if (
      lockedTicket.checkin_start_time
      && new Date(lockedTicket.checkin_start_time).getTime() > Date.now()
    ) {
      return 'CHECKIN_NOT_OPEN';
    }

    if (lockedTicket.session_end_time && new Date(lockedTicket.session_end_time).getTime() < Date.now()) {
      return 'EXPIRED';
    }

    return null;
  }

  async findTicketByRef(ticketRef, preferredEventId = null) {
    const params = [ticketRef];
    let orderClause = '';
    if (preferredEventId) {
      params.push(preferredEventId);
      orderClause = `ORDER BY CASE WHEN t.event_id = $2 THEN 0 ELSE 1 END`;
    }

    const { rows } = await db.query(
      `
      ${STAFF_TICKET_SELECT}
      WHERE e.deleted_at IS NULL
        AND (
          t.id::text = $1
          OR UPPER(t.ticket_code) = UPPER($1)
          OR t.qr_code = $1
        )
      ${orderClause}
      LIMIT 1
      `,
      params,
    );

    return rows[0] || null;
  }

  async checkInTicket(ticketId, staffId, method = 'MANUAL') {
    const client = await db.getClient();

    try {
      await client.query('BEGIN');

      const lockResult = await client.query(
        `
        SELECT
          t.id,
          t.ticket_code,
          t.status,
          t.event_id,
          t.checked_in_at,
          COALESCE(t.attendee_name, o.buyer_name) AS attendee_name,
          e.organizer_id,
          e.status AS event_status,
          es.status AS session_status,
          es.end_time AS session_end_time,
          COALESCE(es.checkin_start_time, es.start_time) AS checkin_start_time,
          o.status AS order_status,
          EXISTS (
            SELECT 1
            FROM refund_requests rr
            WHERE (rr.ticket_id = t.id OR (rr.ticket_id IS NULL AND rr.order_id = o.id))
              AND rr.status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED')
          ) AS has_open_refund,
          EXISTS (
            SELECT 1
            FROM event_reschedule_ticket_responses rtr
            JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
            WHERE rtr.ticket_id = t.id
              AND rtr.response_status = 'PENDING'
              AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
          ) AS has_pending_reschedule_response,
          EXISTS (
            SELECT 1
            FROM event_staffs staff_scope
            WHERE staff_scope.event_id = t.event_id
              AND staff_scope.staff_id = $2
              AND (
                staff_scope.session_ids IS NULL
                OR jsonb_array_length(staff_scope.session_ids) = 0
                OR staff_scope.session_ids @> to_jsonb(t.event_session_id::text)
              )
          ) AS has_staff_access,
          staff_gate.gate_id AS staff_gate_id,
          staff_gate.gate_name AS staff_gate_name
        FROM tickets t
        JOIN event_sessions es ON es.id = t.event_session_id
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        JOIN events e ON e.id = t.event_id
        LEFT JOIN LATERAL (
          SELECT
            ss_es.gate_id,
            COALESCE(ss_eg.name, ss_es.gate) AS gate_name
          FROM event_staffs ss_es
          LEFT JOIN event_gates ss_eg ON ss_eg.id = ss_es.gate_id
          WHERE ss_es.event_id = t.event_id
            AND ss_es.staff_id = $2
          LIMIT 1
        ) staff_gate ON true
        WHERE t.id = $1
          AND e.deleted_at IS NULL
        FOR UPDATE OF t
        `,
        [ticketId, staffId],
      );

      const lockedTicket = lockResult.rows[0];
      if (!lockedTicket) {
        await client.query('ROLLBACK');
        return { state: 'NOT_FOUND' };
      }

      // BR-RL-04, AC-SC-06: Staff must be assigned to this event
      if (!lockedTicket.has_staff_access) {
        await client.query('ROLLBACK');
        return { state: 'FORBIDDEN_ACTION', ticket: lockedTicket };
      }

      // Manual checkin subscription guard
      if (method === 'MANUAL') {
        const isAllowed = await subscriptionGuard.isManualCheckinAllowed(lockedTicket.organizer_id);
        if (!isAllowed) {
          await client.query('ROLLBACK');
          return { state: 'MANUAL_CHECKIN_NOT_ALLOWED', ticket: lockedTicket };
        }
      }

      const invalidState = this.validateTicketCheckInState(lockedTicket);
      if (invalidState) {
        await client.query('ROLLBACK');
        return { state: invalidState, ticket: lockedTicket };
      }

      await client.query(
        `
        UPDATE tickets
        SET status = 'USED',
            checked_in_at = now(),
            checked_in_by = $2,
            checkin_method = $3,
            checked_in_gate_id = $4,
            checked_in_gate = $5
        WHERE id = $1
        `,
        [
          ticketId,
          staffId,
          method || 'QR',
          lockedTicket.staff_gate_id || null,
          lockedTicket.staff_gate_name || null,
        ],
      );

      const ticketResult = await client.query(
        `
        ${STAFF_TICKET_SELECT}
        WHERE t.id = $1
        LIMIT 1
        `,
        [ticketId],
      );

      await client.query('COMMIT');
      return { state: 'CHECKED_IN', ticket: ticketResult.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async checkInTicketByDevice(ticketId, deviceId, assignedEventId, { gateId = null, gateName = null } = {}) {
    const client = await db.getClient();

    try {
      await client.query('BEGIN');

      const lockResult = await client.query(
        `
        SELECT
          t.id,
          t.ticket_code,
          t.status,
          t.event_id,
          t.checked_in_at,
          e.slug AS event_slug,
          e.status AS event_status,
          es.status AS session_status,
          es.end_time AS session_end_time,
          COALESCE(es.checkin_start_time, es.start_time) AS checkin_start_time,
          o.status AS order_status,
          EXISTS (
            SELECT 1
            FROM refund_requests rr
            WHERE (rr.ticket_id = t.id OR (rr.ticket_id IS NULL AND rr.order_id = o.id))
              AND rr.status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED')
          ) AS has_open_refund,
          EXISTS (
            SELECT 1
            FROM event_reschedule_ticket_responses rtr
            JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
            WHERE rtr.ticket_id = t.id
              AND rtr.response_status = 'PENDING'
              AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
          ) AS has_pending_reschedule_response
        FROM tickets t
        JOIN event_sessions es ON es.id = t.event_session_id
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        JOIN events e ON e.id = t.event_id
        WHERE t.id = $1
          AND e.deleted_at IS NULL
        FOR UPDATE OF t
        `,
        [ticketId],
      );

      const lockedTicket = lockResult.rows[0];
      if (!lockedTicket) {
        await client.query('ROLLBACK');
        return { state: 'NOT_FOUND' };
      }

      if (!assignedEventId || lockedTicket.event_id !== assignedEventId) {
        await client.query('ROLLBACK');
        return { state: 'WRONG_EVENT', ticket: lockedTicket };
      }

      const invalidState = this.validateTicketCheckInState(lockedTicket);
      if (invalidState) {
        await client.query('ROLLBACK');
        return { state: invalidState, ticket: lockedTicket };
      }

      await client.query(
        `
        UPDATE tickets
        SET status = 'USED',
            checked_in_at = now(),
            checked_in_device_id = $2,
            checkin_method = 'ESP32_QR',
            checked_in_gate_id = $3,
            checked_in_gate = $4
        WHERE id = $1
        `,
        [ticketId, deviceId, gateId || null, gateName || null],
      );

      const ticketResult = await client.query(
        `
        ${STAFF_TICKET_SELECT}
        WHERE t.id = $1
        LIMIT 1
        `,
        [ticketId],
      );

      await client.query('COMMIT');
      return { state: 'CHECKED_IN', ticket: ticketResult.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findStaffActiveGateContext(staffId, preferredEventId = null) {
    const { rows } = await db.query(
      `
      SELECT
        es.event_id,
        es.gate_id,
        COALESCE(eg.name, es.gate) AS gate_name
      FROM event_staffs es
      JOIN events e ON e.id = es.event_id
      LEFT JOIN event_gates eg ON eg.id = es.gate_id
      WHERE es.staff_id = $1
        AND e.deleted_at IS NULL
        AND (
          e.status = 'PUBLISHED'
          OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')
        )
        AND COALESCE(e.end_time, e.start_time) >= now()
      ORDER BY
        CASE WHEN $2::uuid IS NOT NULL AND es.event_id = $2::uuid THEN 0 ELSE 1 END,
        e.start_time ASC
      LIMIT 1
      `,
      [staffId, preferredEventId || null],
    );
    return rows[0] || null;
  }

  async insertStaffScanLog({
    staffId,
    eventId = null,
    ticketId = null,
    ticketCode = null,
    qrCodeRaw = null,
    action = 'verify',
    result,
    success = false,
    message = null,
    attendeeName = null,
    gateId = null,
    gateName = null,
  }) {
    const trimTo = (val, maxLen) => {
      if (val === null || val === undefined) return null;
      const str = String(val).trim();
      if (!str) return null;
      return str.length > maxLen ? str.slice(0, maxLen) : str;
    };

    const { rows } = await db.query(
      `
      INSERT INTO checkin_device_logs (
        device_id,
        staff_id,
        source,
        event_id,
        ticket_id,
        ticket_code,
        qr_code_raw,
        action,
        result,
        success,
        message,
        attendee_name,
        gate_id,
        gate_name
      )
      VALUES (NULL, $1, 'STAFF', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING id, scanned_at
      `,
      [
        staffId,
        eventId || null,
        ticketId || null,
        trimTo(ticketCode, 100),
        trimTo(qrCodeRaw, 255),
        trimTo(action, 20) || 'verify',
        trimTo(result, 40) || 'INVALID',
        Boolean(success),
        trimTo(message, 255),
        trimTo(attendeeName, 255),
        gateId || null,
        trimTo(gateName, 100),
      ],
    );
    return rows[0];
  }

  /**
   * Cancel free ticket / 0d order ticket (Decision 2.7)
   * Locking order: orders (FOR UPDATE) -> tickets (FOR UPDATE) -> session_seats (FOR UPDATE)
   */
  async cancelFreeTicket(ticketId, userId, reason) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      // 1. Initial read to fetch ticket, order, and session start time
      const { rows: [ticket] } = await client.query(
        `
        SELECT
          t.id,
          t.ticket_code,
          t.ticket_source,
          t.status AS ticket_status,
          t.checked_in_at,
          t.session_seat_id,
          t.order_item_id,
          oi.order_id,
          o.user_id AS order_user_id,
          o.order_code,
          o.status AS order_status,
          o.audit_trail,
          es.start_time AS session_start_time
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        JOIN event_sessions es ON es.id = t.event_session_id
        WHERE t.id = $1
        `,
        [ticketId],
      );

      if (!ticket) {
        throw new AppError('Vé không tồn tại', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }

      if (ticket.order_user_id !== userId) {
        throw new AppError('Bạn không có quyền thực hiện thao tác với vé này', 403, ErrorCodes.AUTH_FORBIDDEN);
      }

      // Idempotency: If ticket is already cancelled, return existing state
      if (ticket.ticket_status === 'CANCELLED') {
        await client.query('COMMIT');
        return {
          id: ticket.id,
          ticket_code: ticket.ticket_code,
          status: 'CANCELLED',
          order_id: ticket.order_id,
          order_code: ticket.order_code,
          already_cancelled: true,
          message: 'Vé đã được hủy trước đó',
        };
      }

      // Validation 1: Only VALID tickets can be cancelled
      if (ticket.ticket_status !== 'VALID') {
        throw new AppError(`Trạng thái vé (${ticket.ticket_status}) không hợp lệ để hủy`, 400, ErrorCodes.INVALID_INPUT);
      }

      // Validation 2: Cannot cancel checked-in tickets
      if (ticket.checked_in_at) {
        throw new AppError('Vé đã được check-in, không thể hủy', 400, ErrorCodes.INVALID_INPUT);
      }

      // Validation 3: Only CONFIRMED orders and FREE / FULLY_DISCOUNTED tickets can be cancelled via this flow
      if (ticket.order_status !== 'CONFIRMED' || !['FREE', 'FULLY_DISCOUNTED'].includes(ticket.ticket_source)) {
        throw new AppError(
          'Chỉ hỗ trợ hủy vé trực tiếp đối với vé miễn phí hoặc đơn hàng 0đ (CONFIRMED)',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }

      // Validation 4: Deadline is up to 2 hours before session start time
      const sessionStart = new Date(ticket.session_start_time).getTime();
      const twoHoursMs = 2 * 60 * 60 * 1000;
      if (Date.now() > sessionStart - twoHoursMs) {
        throw new AppError(
          'Chỉ có thể hủy vé trước giờ bắt đầu sự kiện ít nhất 2 giờ',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }

      // 2. Lock orders row FOR UPDATE
      const { rows: [lockedOrder] } = await client.query(
        `SELECT id, status, audit_trail FROM orders WHERE id = $1 FOR UPDATE`,
        [ticket.order_id],
      );

      // 3. Lock tickets row FOR UPDATE
      const { rows: [lockedTicket] } = await client.query(
        `SELECT id, status, session_seat_id FROM tickets WHERE id = $1 FOR UPDATE`,
        [ticket.id],
      );

      if (lockedTicket.status === 'CANCELLED') {
        await client.query('COMMIT');
        return {
          id: ticket.id,
          ticket_code: ticket.ticket_code,
          status: 'CANCELLED',
          order_id: ticket.order_id,
          order_code: ticket.order_code,
          already_cancelled: true,
          message: 'Vé đã được hủy trước đó',
        };
      }

      // 4. Update ticket status to CANCELLED
      const updateResult = await client.query(
        `UPDATE tickets SET status = 'CANCELLED' WHERE id = $1 AND status = 'VALID' RETURNING id`,
        [ticket.id],
      );
      if (updateResult.rowCount === 0) {
        // Re-read to confirm status
        const { rows: [checkTicket] } = await client.query('SELECT status FROM tickets WHERE id = $1', [ticket.id]);
        if (checkTicket?.status === 'CANCELLED') {
          await client.query('COMMIT');
          return {
            id: ticket.id,
            ticket_code: ticket.ticket_code,
            status: 'CANCELLED',
            order_id: ticket.order_id,
            already_cancelled: true,
          };
        }
        throw new AppError('Không thể cập nhật trạng thái vé', 500, ErrorCodes.INTERNAL_SERVER_ERROR);
      }

      // 5. Release seat if assigned (only if seat belongs to this order and session's current seat_map)
      const seatIdToRelease = lockedTicket.session_seat_id || ticket.session_seat_id;
      if (seatIdToRelease) {
        await client.query(
          `
          UPDATE session_seats ss
          SET status = 'AVAILABLE', order_id = NULL
          FROM event_sessions es, seats s
          WHERE ss.id = $1
            AND ss.order_id = $2
            AND es.id = ss.event_session_id
            AND s.id = ss.seat_id
            AND es.status <> 'CANCELLED'
            AND (es.seat_map_id IS NULL OR s.seat_map_id = es.seat_map_id)
          `,
          [seatIdToRelease, ticket.order_id],
        );
      }

      // 5b. Resolve any PENDING reschedule response for this cancelled free ticket
      await client.query(
        `UPDATE event_reschedule_ticket_responses
         SET response_status = 'CANCELLED', updated_at = NOW()
         WHERE ticket_id = $1 AND response_status = 'PENDING'`,
        [ticket.id],
      );

      // 6. Check if any non-cancelled tickets remain in this order
      const { rows: [countRow] } = await client.query(
        `
        SELECT COUNT(*)::int AS active_count
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        WHERE oi.order_id = $1 AND t.status != 'CANCELLED'
        `,
        [ticket.order_id],
      );

      let finalOrderStatus = lockedOrder.status;
      if (countRow.active_count === 0) {
        await client.query(
          `UPDATE orders SET status = 'CANCELLED' WHERE id = $1`,
          [ticket.order_id],
        );
        finalOrderStatus = 'CANCELLED';
        if (lockedOrder.promo_code_id) {
          const ordersRepository = require('../orders/orders.repository');
          await ordersRepository.revertPromoCodeUsageForOrder(ticket.order_id, client);
        }
      }

      // 7. Append audit trail to orders
      const auditEntry = {
        action: 'CANCEL_FREE_TICKET',
        ticket_id: ticket.id,
        ticket_code: ticket.ticket_code,
        ticket_source: ticket.ticket_source,
        cancelled_by: userId,
        cancelled_at: new Date().toISOString(),
        reason: reason || 'Khách hàng tự hủy vé miễn phí',
        order_status_after: finalOrderStatus,
      };

      await client.query(
        `
        UPDATE orders
        SET audit_trail = COALESCE(audit_trail, '[]'::jsonb) || $2::jsonb
        WHERE id = $1
        `,
        [ticket.order_id, JSON.stringify([auditEntry])],
      );

      await client.query('COMMIT');

      return {
        id: ticket.id,
        ticket_code: ticket.ticket_code,
        status: 'CANCELLED',
        order_id: ticket.order_id,
        order_code: ticket.order_code,
        order_status: finalOrderStatus,
        message: 'Hủy vé miễn phí thành công',
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

module.exports = new TicketsRepository();
