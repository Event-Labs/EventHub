const db = require('../../infrastructure/database/db.client');

class OrganizerOrdersRepository {
  async findOrdersByOrganizer(organizerId, { page, limit, eventId, status, search }) {
    const offset = (page - 1) * limit;
    const params = [organizerId];
    const conditions = ['o.organizer_id = $1'];
    let idx = 2;

    if (eventId) {
      conditions.push(`e.id = $${idx}`);
      params.push(eventId);
      idx += 1;
    }

    if (status) {
      conditions.push(`o.status = $${idx}`);
      params.push(status.toUpperCase());
      idx += 1;
    }

    if (search) {
      conditions.push(
        `(o.buyer_name ILIKE $${idx} OR o.buyer_email ILIKE $${idx} OR o.order_code ILIKE $${idx})`,
      );
      params.push(`%${search}%`);
      idx += 1;
    }

    const whereClause = conditions.join(' AND ');

    const listQuery = `
      SELECT
        o.id,
        o.order_code,
        o.status,
        o.buyer_name,
        o.buyer_email,
        o.buyer_phone,
        o.subtotal,
        o.discount_amount,
        o.platform_fee,
        o.total_amount,
        o.created_at,
        o.updated_at,
        e.id    AS event_id,
        e.title AS event_title,
        e.slug  AS event_slug,
        COALESCE(
          (SELECT SUM(oi2.quantity) FROM order_items oi2 WHERE oi2.order_id = o.id),
          0
        )::int AS ticket_quantity,
        po.status  AS payment_status,
        po.paid_at AS payment_paid_at
      FROM orders o
      -- Resolve the event for this order via a single LATERAL subquery (avoids row duplication)
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      JOIN events e ON e.id = ev_ref.event_id
      LEFT JOIN LATERAL (
        SELECT status, paid_at
        FROM payment_orders po_inner
        WHERE po_inner.order_id = o.id
        ORDER BY po_inner.created_at DESC
        LIMIT 1
      ) po ON true
      WHERE ${whereClause}
      ORDER BY o.created_at DESC
      LIMIT $${idx} OFFSET $${idx + 1}
    `;

    const countQuery = `
      SELECT COUNT(o.id)::int AS total
      FROM orders o
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      JOIN events e ON e.id = ev_ref.event_id
      WHERE ${whereClause}
    `;

    params.push(limit, offset);

    const [listRes, countRes] = await Promise.all([
      db.query(listQuery, params),
      db.query(countQuery, params.slice(0, params.length - 2)), // exclude limit/offset
    ]);

    return {
      items: listRes.rows,
      total: countRes.rows[0]?.total ?? 0,
    };
  }

  async findOrderDetailByOrganizer(organizerId, orderId) {
    const orderRes = await db.query(
      `
      SELECT
        o.id,
        o.order_code,
        o.status,
        o.buyer_name,
        o.buyer_email,
        o.buyer_phone,
        o.subtotal,
        o.discount_amount,
        o.platform_fee,
        o.total_amount,
        o.expired_at,
        o.created_at,
        o.updated_at,
        o.user_id,
        u.full_name AS user_full_name,
        u.email     AS user_email,
        pc.code            AS promo_code,
        pc.discount_type   AS promo_discount_type,
        pc.discount_value  AS promo_discount_value,
        e.id    AS event_id,
        e.title AS event_title,
        e.slug  AS event_slug,
        po.id                    AS payment_order_id,
        po.provider              AS payment_provider,
        po.provider_order_code   AS payment_provider_order_code,
        po.status                AS payment_status,
        po.amount                AS payment_amount,
        po.paid_at               AS payment_paid_at,
        po.provider_transaction_id AS payment_transaction_id
      FROM orders o
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      JOIN events e ON e.id = ev_ref.event_id
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN promo_codes pc ON pc.id = o.promo_code_id
      LEFT JOIN LATERAL (
        SELECT id, provider, provider_order_code, status, amount, paid_at, provider_transaction_id
        FROM payment_orders po_inner
        WHERE po_inner.order_id = o.id
        ORDER BY po_inner.created_at DESC
        LIMIT 1
      ) po ON true
      WHERE o.id = $1
        AND o.organizer_id = $2
      LIMIT 1
      `,
      [orderId, organizerId],
    );

    const order = orderRes.rows[0];
    if (!order) return null;

    const itemsRes = await db.query(
      `
      SELECT
        oi.id,
        oi.quantity,
        oi.unit_price,
        oi.final_price,
        tt.id   AS ticket_type_id,
        tt.name AS ticket_type_name,
        tt.is_seated,
        es.id           AS session_id,
        es.session_name,
        es.start_time   AS session_start_time,
        es.end_time     AS session_end_time,
        v.id            AS venue_id,
        v.name          AS venue_name,
        v.address_line  AS venue_address,
        v.city          AS venue_city,
        ss.id            AS session_seat_id,
        s.row_label,
        s.seat_number
      FROM order_items oi
      JOIN ticket_types tt  ON tt.id = oi.ticket_type_id
      JOIN event_sessions es ON es.id = tt.event_session_id
      JOIN venues v ON v.id = es.venue_id
      LEFT JOIN session_seats ss ON ss.id = oi.session_seat_id
      LEFT JOIN seats s ON s.id = ss.seat_id
      WHERE oi.order_id = $1
      ORDER BY oi.id ASC
      `,
      [orderId],
    );

    return { order, items: itemsRes.rows };
  }

  async findAttendeesByEvent(organizerId, eventId, { page, limit, sessionId, ticketTypeId, status, search }) {
    const offset = (page - 1) * limit;
    const params = [organizerId, eventId];
    const conditions = [
      'e.organizer_id = $1',
      't.event_id = $2',
    ];
    let idx = 3;

    if (sessionId) {
      conditions.push(`t.event_session_id = $${idx}`);
      params.push(sessionId);
      idx += 1;
    }

    if (ticketTypeId) {
      conditions.push(`t.ticket_type_id = $${idx}`);
      params.push(ticketTypeId);
      idx += 1;
    }

    if (status) {
      conditions.push(`t.status = $${idx}`);
      params.push(status.toUpperCase());
      idx += 1;
    }

    if (search) {
      conditions.push(
        `(t.attendee_name ILIKE $${idx} OR t.attendee_email ILIKE $${idx} OR t.ticket_code ILIKE $${idx})`,
      );
      params.push(`%${search}%`);
      idx += 1;
    }

    const whereClause = conditions.join(' AND ');

    const listQuery = `
      SELECT
        t.id,
        t.ticket_code,
        t.status,
        COALESCE(NULLIF(t.attendee_name, ''), o.buyer_name, u.full_name)  AS attendee_name,
        COALESCE(NULLIF(t.attendee_email, ''), o.buyer_email, u.email)    AS attendee_email,
        u.avatar_url    AS attendee_avatar_url,
        t.checked_in_at,
        t.created_at,
        tt.id   AS ticket_type_id,
        tt.name AS ticket_type_name,
        tt.price AS ticket_type_price,
        es.id           AS session_id,
        COALESCE(es.session_name, TO_CHAR(es.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI')) AS session_name,
        es.start_time   AS session_start_time,
        es.end_time     AS session_end_time,
        v.name          AS venue_name,
        v.city          AS venue_city,
        ss.id           AS session_seat_id,
        s.row_label,
        s.seat_number,
        o.id            AS order_id,
        o.order_code,
        o.buyer_name,
        o.buyer_email
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN users u ON u.id = o.user_id
      JOIN events e ON e.id = t.event_id
      JOIN event_sessions es ON es.id = t.event_session_id
      JOIN venues v ON v.id = es.venue_id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
      LEFT JOIN seats s ON s.id = ss.seat_id
      WHERE ${whereClause}
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        AND e.deleted_at IS NULL
      ORDER BY es.start_time ASC, t.attendee_name ASC
      LIMIT $${idx} OFFSET $${idx + 1}
    `;

    const countQuery = `
      SELECT COUNT(t.id)::int AS total
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      JOIN events e ON e.id = t.event_id
      JOIN event_sessions es ON es.id = t.event_session_id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      WHERE ${whereClause}
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        AND e.deleted_at IS NULL
    `;

    params.push(limit, offset);
    const countParams = params.slice(0, params.length - 2);

    const [listRes, countRes] = await Promise.all([
      db.query(listQuery, params),
      db.query(countQuery, countParams),
    ]);

    return {
      items: listRes.rows,
      total: countRes.rows[0]?.total ?? 0,
    };
  }

  async findAttendeesForExport(organizerId, eventId, { sessionId, ticketTypeId, status, search }) {
    const params = [organizerId, eventId];
    const conditions = [
      'e.organizer_id = $1',
      't.event_id = $2',
    ];
    let idx = 3;

    if (sessionId) {
      conditions.push(`t.event_session_id = $${idx}`);
      params.push(sessionId);
      idx += 1;
    }

    if (ticketTypeId) {
      conditions.push(`t.ticket_type_id = $${idx}`);
      params.push(ticketTypeId);
      idx += 1;
    }

    if (status) {
      conditions.push(`t.status = $${idx}`);
      params.push(status.toUpperCase());
      idx += 1;
    }

    if (search) {
      conditions.push(
        `(t.attendee_name ILIKE $${idx} OR t.attendee_email ILIKE $${idx} OR t.ticket_code ILIKE $${idx})`,
      );
      params.push(`%${search}%`);
    }

    const whereClause = conditions.join(' AND ');

    const result = await db.query(
      `
      SELECT
        t.id,
        t.ticket_code,
        t.status,
        COALESCE(NULLIF(t.attendee_name, ''), o.buyer_name, u.full_name)  AS attendee_name,
        COALESCE(NULLIF(t.attendee_email, ''), o.buyer_email, u.email)    AS attendee_email,
        u.avatar_url    AS attendee_avatar_url,
        t.checked_in_at,
        t.created_at,
        tt.id   AS ticket_type_id,
        tt.name AS ticket_type_name,
        tt.price AS ticket_type_price,
        es.id           AS session_id,
        COALESCE(es.session_name, TO_CHAR(es.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI')) AS session_name,
        es.start_time   AS session_start_time,
        es.end_time     AS session_end_time,
        v.name          AS venue_name,
        v.city          AS venue_city,
        ss.id           AS session_seat_id,
        s.row_label,
        s.seat_number,
        o.id            AS order_id,
        o.order_code,
        o.buyer_name,
        o.buyer_email
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN users u ON u.id = o.user_id
      JOIN events e ON e.id = t.event_id
      JOIN event_sessions es ON es.id = t.event_session_id
      JOIN venues v ON v.id = es.venue_id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
      LEFT JOIN seats s ON s.id = ss.seat_id
      WHERE ${whereClause}
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        AND e.deleted_at IS NULL
      ORDER BY es.start_time ASC, t.attendee_name ASC
      `,
      params,
    );

    return result.rows;
  }

  // ─── Check-in Dashboard ────────────────────────────────────────────────────

  /**
   * Aggregate check-in stats for a specific event:
   * - Overall totals (total tickets, checked in, valid, cancelled, check-in rate)
   * - Per-session breakdown
   * - Per-ticket-type breakdown
   * - Check-in timeline
   */
  async getCheckinStats(organizerId, eventId) {
    // Note: Event ownership is already asserted by organizerOrders.service.js
    // Execute stats queries in parallel for high throughput and minimal latency
    const [overallRes, bySessionRes, byTicketTypeRes, timelineRes] = await Promise.all([
      db.query(
        `
        SELECT
          COUNT(t.id)::int                                          AS total_tickets,
          COUNT(t.id) FILTER (WHERE t.status = 'USED')::int        AS checked_in,
          COUNT(t.id) FILTER (WHERE t.status = 'VALID')::int       AS valid,
          COUNT(t.id) FILTER (WHERE t.status = 'CANCELLED')::int   AS cancelled
        FROM tickets t
        WHERE t.event_id = $1
          AND t.status IN ('USED', 'VALID')
        `,
        [eventId],
      ),

      db.query(
        `
        SELECT
          es.id                                                         AS session_id,
          COALESCE(es.session_name, TO_CHAR(es.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI')) AS session_name,
          es.start_time,
          es.end_time,
          v.name                                                        AS venue_name,
          COUNT(t.id)::int                                              AS total_tickets,
          COUNT(t.id) FILTER (WHERE t.status = 'USED')::int            AS checked_in,
          COUNT(t.id) FILTER (WHERE t.status = 'VALID')::int           AS valid
        FROM event_sessions es
        JOIN venues v ON v.id = es.venue_id
        LEFT JOIN tickets t ON t.event_session_id = es.id AND t.status IN ('USED', 'VALID')
        WHERE es.event_id = $1
        GROUP BY es.id, es.session_name, es.start_time, es.end_time, v.name
        ORDER BY es.start_time ASC
        `,
        [eventId],
      ),

      db.query(
        `
        SELECT
          es.id                                                         AS session_id,
          COALESCE(es.session_name, TO_CHAR(es.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI')) AS session_name,
          es.start_time                                                 AS session_start_time,
          tt.id                                                         AS ticket_type_id,
          BTRIM(tt.name)                                                AS ticket_type_name,
          tt.price,
          COUNT(t.id)::int                                              AS total_tickets,
          COUNT(t.id) FILTER (WHERE t.status = 'USED')::int            AS checked_in,
          COUNT(t.id) FILTER (WHERE t.status = 'VALID')::int           AS valid
        FROM ticket_types tt
        JOIN event_sessions es ON es.id = tt.event_session_id
        LEFT JOIN tickets t ON t.ticket_type_id = tt.id AND t.status IN ('USED', 'VALID')
        WHERE es.event_id = $1
        GROUP BY es.id, es.session_name, es.start_time, tt.id, tt.name, tt.price
        ORDER BY es.start_time ASC, tt.price ASC, BTRIM(tt.name) ASC
        `,
        [eventId],
      ),

      db.query(
        `
        SELECT
          t.checked_in_at
        FROM tickets t
        WHERE t.event_id = $1
          AND t.status = 'USED'
          AND t.checked_in_at IS NOT NULL
        ORDER BY t.checked_in_at ASC
        LIMIT 3000
        `,
        [eventId],
      ),
    ]);

    const overall = overallRes.rows[0] ?? { total_tickets: 0, checked_in: 0, valid: 0, cancelled: 0 };
    const bySessionTicketType = byTicketTypeRes.rows.map((tt) => ({
      ...tt,
      checkin_rate: tt.total_tickets > 0
        ? Math.round((tt.checked_in / tt.total_tickets) * 100)
        : 0,
    }));

    const mergedTierMap = new Map();
    for (const tt of bySessionTicketType) {
      const key = `${String(tt.ticket_type_name || '').toLowerCase()}::${Number(tt.price || 0)}`;
      const existing = mergedTierMap.get(key);
      if (existing) {
        existing.total_tickets += Number(tt.total_tickets || 0);
        existing.checked_in += Number(tt.checked_in || 0);
        existing.valid += Number(tt.valid || 0);
      } else {
        mergedTierMap.set(key, {
          ticket_type_id: tt.ticket_type_id,
          ticket_type_name: tt.ticket_type_name,
          price: tt.price,
          total_tickets: Number(tt.total_tickets || 0),
          checked_in: Number(tt.checked_in || 0),
          valid: Number(tt.valid || 0),
        });
      }
    }

    const byTicketType = Array.from(mergedTierMap.values())
      .map((tt) => ({
        ...tt,
        checkin_rate: tt.total_tickets > 0
          ? Math.round((tt.checked_in / tt.total_tickets) * 100)
          : 0,
      }))
      .sort((a, b) => {
        const priceDiff = Number(a.price || 0) - Number(b.price || 0);
        if (priceDiff !== 0) return priceDiff;
        return String(a.ticket_type_name || '').localeCompare(String(b.ticket_type_name || ''));
      });

    return {
      overall: {
        ...overall,
        checkin_rate: overall.total_tickets > 0
          ? Math.round((overall.checked_in / overall.total_tickets) * 100)
          : 0,
      },
      by_session: bySessionRes.rows.map((s) => ({
        ...s,
        checkin_rate: s.total_tickets > 0
          ? Math.round((s.checked_in / s.total_tickets) * 100)
          : 0,
      })),
      by_ticket_type: byTicketType,
      by_session_ticket_type: bySessionTicketType,
      checkin_timeline: timelineRes.rows.map((r) => r.checked_in_at),
    };
  }

  async getCheckinHistory(
    eventId,
    { page = 1, limit = 10, result = 'OK', source = 'ALL', gateId = null } = {},
  ) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 10));
    const offset = (safePage - 1) * safeLimit;
    const includeAllScans = String(result || 'OK').toUpperCase() === 'ALL';
    const normalizedSource = ['STAFF', 'IOT'].includes(String(source || 'ALL').toUpperCase())
      ? String(source).toUpperCase()
      : 'ALL';

    const gatesRes = await db.query(
      `
      SELECT id, name
      FROM event_gates
      WHERE event_id = $1
      ORDER BY sort_order ASC, name ASC
      `,
      [eventId],
    );
    const gates = gatesRes.rows || [];
    const selectedGate = gateId ? gates.find((g) => g.id === gateId) : null;
    const gateNameFilter = selectedGate?.name ? selectedGate.name.trim() : null;

    const combinedCte = `
      WITH ticket_history AS (
        SELECT
          t.id,
          t.id AS ticket_id,
          t.ticket_code,
          COALESCE(t.attendee_name, o.buyer_name, 'Không rõ') AS attendee_name,
          COALESCE(t.attendee_email, o.buyer_email) AS attendee_email,
          tt.name AS ticket_type_name,
          esess.session_name,
          CASE
            WHEN s.row_label IS NOT NULL OR s.seat_number IS NOT NULL
              THEN CONCAT(COALESCE(s.row_label, ''), COALESCE(s.seat_number::text, ''))
            ELSE NULL
          END AS seat_label,
          COALESCE(t.checkin_method, 'MANUAL') AS method,
          CASE WHEN t.checked_in_device_id IS NOT NULL THEN 'IOT' ELSE 'STAFF' END AS source,
          COALESCE(t.checked_in_device_id, t.checked_in_by) AS actor_id,
          COALESCE(dev.name, dev.mac_address, checker.full_name, checker.email, 'Không rõ') AS actor_name,
          COALESCE(t.checked_in_gate_id, dev.assigned_gate_id, checker_es.gate_id) AS gate_id,
          COALESCE(t_gate.name, t.checked_in_gate, dev_gate.name, dev.assigned_gate, checker_gate.name, checker_es.gate) AS gate_name,
          'OK'::varchar AS result,
          NULL::varchar AS result_message,
          t.checked_in_at
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        JOIN ticket_types tt ON tt.id = t.ticket_type_id
        LEFT JOIN event_sessions esess ON esess.id = t.event_session_id
        LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
        LEFT JOIN seats s ON s.id = ss.seat_id
        LEFT JOIN users checker ON checker.id = t.checked_in_by
        LEFT JOIN event_staffs checker_es ON checker_es.event_id = t.event_id AND checker_es.staff_id = t.checked_in_by
        LEFT JOIN event_gates checker_gate ON checker_gate.id = checker_es.gate_id
        LEFT JOIN checkin_devices dev ON dev.id = t.checked_in_device_id
        LEFT JOIN event_gates dev_gate ON dev_gate.id = dev.assigned_gate_id
        LEFT JOIN event_gates t_gate ON t_gate.id = t.checked_in_gate_id
        WHERE t.event_id = $1
          AND t.status = 'USED'
          AND (
            $2::uuid IS NULL
            OR COALESCE(t.checked_in_gate_id, dev.assigned_gate_id, checker_es.gate_id) = $2::uuid
            OR (
              $3::text IS NOT NULL
              AND LOWER(TRIM(COALESCE(t_gate.name, t.checked_in_gate, dev_gate.name, dev.assigned_gate, checker_gate.name, checker_es.gate, ''))) = LOWER(TRIM($3::text))
            )
          )
      ),
      scan_logs AS (
        SELECT
          l.id,
          l.ticket_id,
          COALESCE(l.ticket_code, t.ticket_code, l.qr_code_raw) AS ticket_code,
          COALESCE(l.attendee_name, t.attendee_name, o.buyer_name, 'Không rõ') AS attendee_name,
          COALESCE(t.attendee_email, o.buyer_email) AS attendee_email,
          tt.name AS ticket_type_name,
          esess.session_name,
          CASE
            WHEN s.row_label IS NOT NULL OR s.seat_number IS NOT NULL
              THEN CONCAT(COALESCE(s.row_label, ''), COALESCE(s.seat_number::text, ''))
            ELSE NULL
          END AS seat_label,
          CASE
            WHEN l.device_id IS NOT NULL THEN 'ESP32_QR'::varchar
            WHEN UPPER(COALESCE(l.action, '')) = 'MANUAL' THEN 'MANUAL'::varchar
            ELSE 'QR'::varchar
          END AS method,
          CASE
            WHEN l.source = 'STAFF' OR (l.device_id IS NULL AND l.staff_id IS NOT NULL) THEN 'STAFF'::text
            ELSE 'IOT'::text
          END AS source,
          COALESCE(l.device_id, l.staff_id) AS actor_id,
          CASE
            WHEN l.source = 'STAFF' OR (l.device_id IS NULL AND l.staff_id IS NOT NULL)
              THEN COALESCE(staff_u.full_name, staff_u.email, 'Nhân viên')
            ELSE COALESCE(dev.name, dev.mac_address, 'Thiết bị IoT')
          END AS actor_name,
          COALESCE(l.gate_id, dev.assigned_gate_id, log_es.gate_id) AS gate_id,
          COALESCE(l_gate.name, l.gate_name, dev_gate.name, dev.assigned_gate, log_es_gate.name, log_es.gate) AS gate_name,
          l.result::varchar AS result,
          l.message::varchar AS result_message,
          l.scanned_at AS checked_in_at
        FROM checkin_device_logs l
        LEFT JOIN checkin_devices dev ON dev.id = l.device_id
        LEFT JOIN users staff_u ON staff_u.id = l.staff_id
        LEFT JOIN event_staffs log_es ON log_es.event_id = COALESCE(l.event_id, dev.assigned_event_id) AND log_es.staff_id = l.staff_id
        LEFT JOIN event_gates log_es_gate ON log_es_gate.id = log_es.gate_id
        LEFT JOIN event_gates dev_gate ON dev_gate.id = dev.assigned_gate_id
        LEFT JOIN event_gates l_gate ON l_gate.id = l.gate_id
        LEFT JOIN tickets t ON t.id = l.ticket_id
        LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
        LEFT JOIN event_sessions esess ON esess.id = t.event_session_id
        LEFT JOIN order_items oi ON oi.id = t.order_item_id
        LEFT JOIN orders o ON o.id = oi.order_id
        LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
        LEFT JOIN seats s ON s.id = ss.seat_id
        WHERE COALESCE(l.event_id, dev.assigned_event_id) = $1
          AND (${includeAllScans ? 'true' : "l.result = 'OK'"})
          AND (
            $2::uuid IS NULL
            OR COALESCE(l.gate_id, dev.assigned_gate_id, log_es.gate_id) = $2::uuid
            OR (
              $3::text IS NOT NULL
              AND LOWER(TRIM(COALESCE(l_gate.name, l.gate_name, dev_gate.name, dev.assigned_gate, log_es_gate.name, log_es.gate, ''))) = LOWER(TRIM($3::text))
            )
          )
          AND (
            ${includeAllScans ? "l.result <> 'OK' OR " : ''}NOT EXISTS (
              SELECT 1
              FROM ticket_history th
              WHERE (l.ticket_id IS NOT NULL AND th.ticket_id = l.ticket_id)
                 OR (l.ticket_id IS NULL AND l.ticket_code IS NOT NULL AND th.ticket_code = l.ticket_code)
            )
          )
      ),
      combined AS (
        SELECT * FROM ticket_history
        UNION ALL
        SELECT * FROM scan_logs
      )
    `;

    const [countsRes, historyRes] = await Promise.all([
      db.query(
        `
        ${combinedCte}
        SELECT
          COUNT(*)::int AS all_count,
          COUNT(*) FILTER (WHERE combined.source <> 'IOT')::int AS staff_count,
          COUNT(*) FILTER (WHERE combined.source = 'IOT')::int AS iot_count
        FROM combined
        `,
        [eventId, gateId || null, gateNameFilter],
      ),
      db.query(
        `
        ${combinedCte}
        SELECT *
        FROM combined
        WHERE ($4::text = 'ALL' OR combined.source = $4::text)
        ORDER BY combined.checked_in_at DESC NULLS LAST
        LIMIT $5 OFFSET $6
        `,
        [eventId, gateId || null, gateNameFilter, normalizedSource, safeLimit, offset],
      ),
    ]);

    const countsRow = countsRes.rows[0] || { all_count: 0, staff_count: 0, iot_count: 0 };
    const total = normalizedSource === 'STAFF'
      ? countsRow.staff_count
      : (normalizedSource === 'IOT' ? countsRow.iot_count : countsRow.all_count);
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));

    return {
      gates,
      items: historyRes.rows,
      counts: {
        all: countsRow.all_count,
        staff: countsRow.staff_count,
        iot: countsRow.iot_count,
      },
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        total_pages: totalPages,
        has_more: safePage * safeLimit < total,
      },
    };
  }

  // ─── Revenue Dashboard ─────────────────────────────────────────────────────

  /**
   * Aggregate revenue stats for the organizer:
   * - Overall totals (gross, subscription cost, net)
   * - Per-event breakdown
   * - Daily revenue for last 30 days (for chart)
   */
  async getRevenueStats(organizerId, { eventId, dateFrom, dateTo } = {}) {
    let effectiveDateFrom = dateFrom || null;
    let effectiveDateTo = dateTo || null;
    let appliedDateRange = null;

    if (!effectiveDateFrom && !effectiveDateTo) {
      const formatVnYmd = (value) => {
        if (!value) return null;
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return null;
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Ho_Chi_Minh',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      };

      const boundsRes = eventId
        ? await db.query(
            `
            SELECT
              (
                SELECT MIN(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
                  AND EXISTS (
                    SELECT 1
                    FROM order_items oi
                    JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                    JOIN event_sessions es ON es.id = tt.event_session_id
                    WHERE oi.order_id = o.id
                      AND es.event_id = $2
                  )
              ) AS first_sale_at,
              (
                SELECT MAX(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
                  AND EXISTS (
                    SELECT 1
                    FROM order_items oi
                    JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                    JOIN event_sessions es ON es.id = tt.event_session_id
                    WHERE oi.order_id = o.id
                      AND es.event_id = $2
                  )
              ) AS last_sale_at,
              COALESCE(time_summary.start_time, e.start_time, e.created_at) AS event_start_at,
              COALESCE(
                time_summary.end_time,
                e.end_time,
                COALESCE(time_summary.start_time, e.start_time) + INTERVAL '4 hours'
              ) AS event_end_at
            FROM events e
            LEFT JOIN LATERAL (
              SELECT MIN(es.start_time) AS start_time, MAX(es.end_time) AS end_time
              FROM event_sessions es
              WHERE es.event_id = e.id
            ) time_summary ON true
            WHERE e.id = $2
              AND e.organizer_id = $1
              AND e.deleted_at IS NULL
            LIMIT 1
            `,
            [organizerId, eventId],
          )
        : await db.query(
            `
            SELECT
              (
                SELECT MIN(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
              ) AS first_sale_at,
              (
                SELECT MAX(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
              ) AS last_sale_at,
              (
                SELECT MIN(e.created_at)
                FROM events e
                WHERE e.organizer_id = $1
                  AND e.deleted_at IS NULL
              ) AS event_start_at,
              GREATEST(
                COALESCE((
                  SELECT MAX(o.created_at)
                  FROM orders o
                  WHERE o.organizer_id = $1
                    AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
                ), NOW()),
                NOW()
              ) AS event_end_at
            `,
            [organizerId],
          );

      const bounds = boundsRes.rows[0];
      if (bounds) {
        const rawFrom = bounds.first_sale_at || bounds.event_start_at || new Date();
        const rawToCandidate = bounds.event_end_at || bounds.last_sale_at || new Date();
        const fromDateObj = new Date(rawFrom);
        const toDateObj = new Date(rawToCandidate);
        const normalizedTo =
          !Number.isNaN(fromDateObj.getTime()) &&
          !Number.isNaN(toDateObj.getTime()) &&
          toDateObj < fromDateObj
            ? fromDateObj
            : toDateObj;

        const fromYmd = formatVnYmd(fromDateObj);
        const toYmd = formatVnYmd(normalizedTo) || fromYmd;

        if (fromYmd && toYmd) {
          effectiveDateFrom = `${fromYmd}T00:00:00.000+07:00`;
          effectiveDateTo = `${toYmd}T23:59:59.999+07:00`;
          appliedDateRange = {
            date_from: effectiveDateFrom,
            date_to: effectiveDateTo,
            from_date: fromYmd,
            to_date: toYmd,
          };
        }
      }
    }

    const baseConditions = ['o.organizer_id = $1', "o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')"];
    const params = [organizerId];
    let idx = 2;

    if (eventId) {
      baseConditions.push(`ev_ref.event_id = $${idx}`);
      params.push(eventId);
      idx += 1;
    }
    if (effectiveDateFrom) {
      baseConditions.push(`o.created_at >= $${idx}`);
      params.push(effectiveDateFrom);
      idx += 1;
    }
    if (effectiveDateTo) {
      baseConditions.push(`o.created_at <= $${idx}`);
      params.push(effectiveDateTo);
      idx += 1;
    }

    const whereClause = baseConditions.join(' AND ');

    const periodConditions = ['o.organizer_id = $1', "o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')"];
    const periodParams = [organizerId];
    let periodIdx = 2;
    if (effectiveDateFrom) {
      periodConditions.push(`o.created_at >= $${periodIdx}`);
      periodParams.push(effectiveDateFrom);
      periodIdx += 1;
    }
    if (effectiveDateTo) {
      periodConditions.push(`o.created_at <= $${periodIdx}`);
      periodParams.push(effectiveDateTo);
    }

    const { rows: subscriptionTableRows } = await db.query(
      "SELECT to_regclass('public.subscription_payment_orders') AS table_name",
    );
    const hasSubscriptionPayments = Boolean(subscriptionTableRows[0]?.table_name);

    let subscriptionCost = 0;
    if (hasSubscriptionPayments) {
      const subscriptionConditions = ['spo.organizer_id = $1', "spo.status = 'PAID'"];
      const subscriptionParams = [organizerId];
      let subscriptionIdx = 2;
      if (effectiveDateFrom) {
        subscriptionConditions.push(`spo.paid_at >= $${subscriptionIdx}`);
        subscriptionParams.push(effectiveDateFrom);
        subscriptionIdx += 1;
      }
      if (effectiveDateTo) {
        subscriptionConditions.push(`spo.paid_at <= $${subscriptionIdx}`);
        subscriptionParams.push(effectiveDateTo);
      }

      const subscriptionCostRes = await db.query(
        `
        SELECT COALESCE(SUM(spo.amount), 0)::numeric AS subscription_cost
        FROM subscription_payment_orders spo
        WHERE ${subscriptionConditions.join(' AND ')}
        `,
        subscriptionParams,
      );
      subscriptionCost = Number(subscriptionCostRes.rows[0]?.subscription_cost || 0);
    }

    const periodGrossRes = await db.query(
      `
      WITH paid_orders AS (
        SELECT o.id, o.total_amount, COALESCE(o.refunded_amount, 0) AS refunded_amount
        FROM orders o
        WHERE ${periodConditions.join(' AND ')}
      )
      SELECT
        COALESCE(SUM(GREATEST(0, total_amount - refunded_amount)), 0)::numeric AS gross_revenue,
        COALESCE(SUM(total_amount), 0)::numeric AS gross_before_refunds,
        COALESCE(SUM(refunded_amount), 0)::numeric AS completed_refund_amount
      FROM paid_orders
      `,
      periodParams,
    );
    const periodGrossRevenue = Number(periodGrossRes.rows[0]?.gross_revenue || 0);

    const overallRes = await db.query(
      `
      WITH paid_orders AS (
        SELECT
          o.id,
          o.total_amount,
          COALESCE(o.refunded_amount, 0) AS refunded_amount,
          o.discount_amount
        FROM orders o
        JOIN LATERAL (
          SELECT es_inner.event_id
          FROM order_items oi_inner
          JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
          JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
          WHERE oi_inner.order_id = o.id
          LIMIT 1
        ) ev_ref ON true
        WHERE ${whereClause}
      )
      SELECT
        COUNT(DISTINCT id)::int                                      AS total_orders,
        COALESCE(SUM(total_amount), 0)::numeric                      AS gross_revenue,
        COALESCE(SUM(refunded_amount), 0)::numeric                   AS completed_refund_amount,
        COALESCE((
          SELECT SUM(rr.refund_amount)
          FROM refund_requests rr
          WHERE rr.order_id IN (SELECT id FROM paid_orders)
            AND rr.status IN ('PENDING', 'APPROVED', 'AWAITING_BANK_INFO', 'PROCESSING', 'SUBMITTED', 'RECONCILING')
        ), 0)::numeric                                               AS pending_refund_amount,
        0::numeric                                                   AS total_platform_fee,
        COALESCE(SUM(GREATEST(0, total_amount - refunded_amount)), 0)::numeric AS ticket_net_revenue,
        COALESCE(SUM(discount_amount), 0)::numeric                   AS total_discount,
        COALESCE(
          (SELECT COUNT(*)::int
           FROM tickets t2
           JOIN order_items oi2 ON oi2.id = t2.order_item_id
           WHERE oi2.order_id IN (SELECT id FROM paid_orders)
             AND t2.status NOT IN ('REFUNDED', 'CANCELLED')),
          0
        )::int AS total_tickets_sold
      FROM paid_orders
      `,
      params,
    );

    const byEventRes = await db.query(
      `
      SELECT
        e.id    AS event_id,
        e.title AS event_title,
        e.status AS event_status,
        e.start_time,
        COUNT(DISTINCT o.id)::int                          AS total_orders,
        COALESCE(SUM(o.total_amount), 0)::numeric          AS gross_revenue,
        COALESCE(SUM(COALESCE(o.refunded_amount, 0)), 0)::numeric AS completed_refund_amount,
        COALESCE(SUM(o.discount_amount), 0)::numeric       AS total_discount,
        0::numeric                                         AS platform_fee,
        COALESCE(SUM(GREATEST(0, o.total_amount - COALESCE(o.refunded_amount, 0))), 0)::numeric AS ticket_net_revenue,
        COALESCE(SUM(oi_cnt.qty), 0)::int                  AS tickets_sold
      FROM orders o
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      JOIN events e ON e.id = ev_ref.event_id
      LEFT JOIN LATERAL (
        SELECT COALESCE(COUNT(t.id) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED')), 0)::int AS qty
        FROM order_items oi
        LEFT JOIN tickets t ON t.order_item_id = oi.id
        WHERE oi.order_id = o.id
      ) oi_cnt ON true
      WHERE o.organizer_id = $1
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
        ${eventId ? `AND e.id = $${params.indexOf(eventId) + 1}` : ''}
        ${effectiveDateFrom ? `AND o.created_at >= $${params.indexOf(effectiveDateFrom) + 1}` : ''}
        ${effectiveDateTo ? `AND o.created_at <= $${params.indexOf(effectiveDateTo) + 1}` : ''}
      GROUP BY e.id, e.title, e.status, e.start_time
      ORDER BY ticket_net_revenue DESC
      `,
      params,
    );

    // Daily revenue for last 30 days (or filtered range)
    const dailyParams = [organizerId];
    const dailyFrom = effectiveDateFrom || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const dailyTo = effectiveDateTo || new Date().toISOString();
    dailyParams.push(dailyFrom, dailyTo);
    if (eventId) dailyParams.push(eventId);

    const dailyRes = await db.query(
      `
      SELECT
        DATE(o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') AS day,
        COUNT(DISTINCT o.id)::int                           AS orders,
        COALESCE(SUM(o.total_amount), 0)::numeric           AS gross_revenue,
        COALESCE(SUM(COALESCE(o.refunded_amount, 0)), 0)::numeric AS completed_refund_amount,
        0::numeric                                          AS platform_fee,
        COALESCE(SUM(GREATEST(0, o.total_amount - COALESCE(o.refunded_amount, 0))), 0)::numeric AS ticket_net_revenue,
        COALESCE(SUM(oi_cnt.qty), 0)::int                   AS tickets_sold
      FROM orders o
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(COUNT(t.id) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED')), 0)::int AS qty
        FROM order_items oi
        LEFT JOIN tickets t ON t.order_item_id = oi.id
        WHERE oi.order_id = o.id
      ) oi_cnt ON true
      WHERE o.organizer_id = $1
        AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
        AND o.created_at >= $2
        AND o.created_at <= $3
        ${eventId ? `AND ev_ref.event_id = $4` : ''}
      GROUP BY day
      ORDER BY day ASC
      `,
      dailyParams,
    );

    const dashboardRes = await db.query(
      `
      SELECT
        COUNT(*)::int AS total_events,
        COUNT(*) FILTER (WHERE status = 'PUBLISHED')::int AS published_events,
        COUNT(*) FILTER (WHERE status = 'DRAFT')::int AS draft_events,
        COUNT(*) FILTER (WHERE status = 'PENDING_REVIEW')::int AS pending_review_events,
        COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_events,
        COUNT(*) FILTER (
          WHERE status = 'PUBLISHED'
            AND start_time <= now()
            AND end_time >= now()
        )::int AS running_events,
        COUNT(*) FILTER (
          WHERE status = 'PUBLISHED'
            AND start_time > now()
        )::int AS upcoming_events
      FROM events
      WHERE organizer_id = $1
        AND deleted_at IS NULL
      `,
      [organizerId],
    );

    const capacityParams = [organizerId];
    if (eventId) capacityParams.push(eventId);
    const capacityRes = await db.query(
      `
      SELECT
        COALESCE(SUM(tt.quantity), 0)::int AS total_capacity,
        COALESCE(AVG(tt.price), 0)::numeric AS avg_listed_ticket_price,
        COUNT(DISTINCT es.id)::int AS total_sessions,
        COUNT(DISTINCT LOWER(TRIM(tt.name)))::int AS total_ticket_types
      FROM events e
      LEFT JOIN event_sessions es ON es.event_id = e.id
      LEFT JOIN ticket_types tt ON tt.event_session_id = es.id
      WHERE e.organizer_id = $1
        AND e.deleted_at IS NULL
        ${eventId ? 'AND e.id = $2' : ''}
      `,
      capacityParams,
    );

    const ticketOpsParams = [organizerId];
    let ticketOpsIdx = 2;
    let ticketOpsEventClause = '';
    if (eventId) {
      ticketOpsEventClause = `AND e.id = $${ticketOpsIdx}`;
      ticketOpsParams.push(eventId);
      ticketOpsIdx += 1;
    }
    const ticketOpsOrderDateConditions = [];
    if (effectiveDateFrom) {
      ticketOpsOrderDateConditions.push(`o.created_at >= $${ticketOpsIdx}`);
      ticketOpsParams.push(effectiveDateFrom);
      ticketOpsIdx += 1;
    }
    if (effectiveDateTo) {
      ticketOpsOrderDateConditions.push(`o.created_at <= $${ticketOpsIdx}`);
      ticketOpsParams.push(effectiveDateTo);
      ticketOpsIdx += 1;
    }
    const ticketOpsOrderDateSql = ticketOpsOrderDateConditions.length
      ? `AND ${ticketOpsOrderDateConditions.join(' AND ')}`
      : '';

    const ticketOpsRes = await db.query(
      `
      SELECT
        COUNT(t.id) FILTER (WHERE t.status IN ('USED', 'VALID', 'REFUND_PENDING', 'REFUND_REQUESTED', 'CANCELLED', 'REFUNDED'))::int AS issued_tickets,
        COUNT(t.id) FILTER (WHERE t.status = 'USED')::int AS checked_in_tickets,
        COUNT(t.id) FILTER (WHERE t.status IN ('VALID', 'REFUND_PENDING', 'REFUND_REQUESTED'))::int AS valid_tickets,
        COUNT(t.id) FILTER (WHERE t.status IN ('CANCELLED', 'REFUNDED'))::int AS cancelled_tickets
      FROM tickets t
      JOIN events e ON e.id = t.event_id
      WHERE e.organizer_id = $1
        AND e.deleted_at IS NULL
        ${ticketOpsEventClause}
        AND EXISTS (
          SELECT 1
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id
          WHERE oi.id = t.order_item_id
            AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
            ${ticketOpsOrderDateSql}
        )
      `,
      ticketOpsParams,
    );

    let ticketTiers = [];
    if (eventId) {
      const tierParams = [organizerId, eventId];
      let tierIdx = 3;
      const tierDateConditions = [];
      if (effectiveDateFrom) {
        tierDateConditions.push(`o.created_at >= $${tierIdx}`);
        tierParams.push(effectiveDateFrom);
        tierIdx += 1;
      }
      if (effectiveDateTo) {
        tierDateConditions.push(`o.created_at <= $${tierIdx}`);
        tierParams.push(effectiveDateTo);
        tierIdx += 1;
      }
      const tierDateSql = tierDateConditions.length ? `AND ${tierDateConditions.join(' AND ')}` : '';

      const ticketTiersRes = await db.query(
        `
        SELECT
          tt.id                                                  AS ticket_type_id,
          tt.name                                                AS ticket_type_name,
          tt.price                                               AS unit_price,
          tt.quantity                                            AS capacity,
          es.session_name                                        AS session_name,
          COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::int AS sold_quantity,
          COALESCE(SUM(oi.final_price) FILTER (WHERE o.id IS NOT NULL), 0)::numeric AS revenue,
          CASE WHEN tt.quantity > 0
            THEN ROUND((COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::numeric / tt.quantity) * 100, 1)
            ELSE 0
          END                                                    AS occupancy_rate
        FROM ticket_types tt
        JOIN event_sessions es ON es.id = tt.event_session_id
        JOIN events e ON e.id = es.event_id
        LEFT JOIN order_items oi ON oi.ticket_type_id = tt.id
        LEFT JOIN orders o ON o.id = oi.order_id
          AND o.organizer_id = $1
          AND o.status IN ('PAID', 'CONFIRMED')
          ${tierDateSql}
        WHERE e.organizer_id = $1
          AND e.deleted_at IS NULL
          AND e.id = $2
        GROUP BY tt.id, tt.name, tt.price, tt.quantity, es.session_name
        ORDER BY sold_quantity DESC, tt.price DESC
        `,
        tierParams,
      );
      ticketTiers = ticketTiersRes.rows;
    }

    const nextEventRes = await db.query(
      `
      SELECT
        e.id,
        e.title,
        e.status,
        e.start_time,
        e.end_time,
        COALESCE((
          SELECT SUM(tt.quantity)
          FROM event_sessions es
          JOIN ticket_types tt ON tt.event_session_id = es.id
          WHERE es.event_id = e.id
        ), 0)::int AS capacity,
        COALESCE((
          SELECT SUM(oi.quantity)
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id
          JOIN ticket_types tt ON tt.id = oi.ticket_type_id
          JOIN event_sessions es ON es.id = tt.event_session_id
          WHERE es.event_id = e.id
            AND o.organizer_id = $1
            AND o.status IN ('PAID', 'CONFIRMED')
        ), 0)::int AS tickets_sold
      FROM events e
      WHERE e.organizer_id = $1
        AND e.deleted_at IS NULL
        AND e.status = 'PUBLISHED'
        AND e.start_time >= now()
      ORDER BY e.start_time ASC
      LIMIT 1
      `,
      [organizerId],
    );

    const currentPlanRes = await db.query(
      `
      SELECT
        os.id,
        os.start_date,
        os.end_date,
        s.name,
        s.price,
        s.max_active_events,
        s.max_tickets_per_event,
        s.max_staff_per_event,
        s.max_ticket_types_per_event,
        s.max_promo_codes_per_event,
        s.analytics_enabled,
        s.ai_report_enabled
      FROM organizer_subscriptions os
      JOIN subscriptions s ON s.id = os.subscription_id
      WHERE os.organizer_id = $1
        AND os.status = 'ACTIVE'
        AND os.start_date <= now()
        AND os.end_date >= now()
        AND s.deleted_at IS NULL
      ORDER BY os.start_date DESC
      LIMIT 1
      `,
      [organizerId],
    );

    const rawOverall = overallRes.rows[0] ?? {
      total_orders: 0,
      gross_revenue: 0,
      total_platform_fee: 0,
      ticket_net_revenue: 0,
      total_discount: 0,
      total_tickets_sold: 0,
    };
    const overallGross = Number(rawOverall.gross_revenue || 0);
    const allocatedSubscriptionCost = periodGrossRevenue > 0
      ? Math.round((subscriptionCost * (overallGross / periodGrossRevenue)) * 100) / 100
      : 0;
    const ticketNetRevenue = Number(rawOverall.ticket_net_revenue || 0);
    const netRevenue = ticketNetRevenue - allocatedSubscriptionCost;

    const byEvent = byEventRes.rows.map((eventRow) => {
      const grossRevenue = Number(eventRow.gross_revenue || 0);
      const eventSubscriptionCost = periodGrossRevenue > 0
        ? Math.round((subscriptionCost * (grossRevenue / periodGrossRevenue)) * 100) / 100
        : 0;
      const eventTicketNet = Number(eventRow.ticket_net_revenue || 0);
      return {
        ...eventRow,
        subscription_cost: eventSubscriptionCost,
        net_revenue: eventTicketNet - eventSubscriptionCost,
      };
    });

    const dailySubscriptionCostByDay = new Map();
    if (hasSubscriptionPayments && !eventId) {
      const dailySubscriptionConditions = ['spo.organizer_id = $1', "spo.status = 'PAID'"];
      const dailySubscriptionParams = [organizerId];
      let dailySubscriptionIdx = 2;
      if (effectiveDateFrom) {
        dailySubscriptionConditions.push(`spo.paid_at >= $${dailySubscriptionIdx}`);
        dailySubscriptionParams.push(effectiveDateFrom);
        dailySubscriptionIdx += 1;
      }
      if (effectiveDateTo) {
        dailySubscriptionConditions.push(`spo.paid_at <= $${dailySubscriptionIdx}`);
        dailySubscriptionParams.push(effectiveDateTo);
      }

      const dailySubscriptionRes = await db.query(
        `
        SELECT
          DATE(spo.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh') AS day,
          COALESCE(SUM(spo.amount), 0)::numeric AS subscription_cost
        FROM subscription_payment_orders spo
        WHERE ${dailySubscriptionConditions.join(' AND ')}
        GROUP BY day
        `,
        dailySubscriptionParams,
      );
      dailySubscriptionRes.rows.forEach((row) => {
        dailySubscriptionCostByDay.set(String(row.day), Number(row.subscription_cost || 0));
      });
    }

    const dailyRevenue = dailyRes.rows.map((row) => {
      const dailySubscriptionCost = dailySubscriptionCostByDay.get(String(row.day)) || 0;
      return {
        ...row,
        subscription_cost: dailySubscriptionCost,
        net_revenue: Number(row.ticket_net_revenue || 0) - dailySubscriptionCost,
      };
    });

    const dashboard = dashboardRes.rows[0] ?? {};
    const capacity = capacityRes.rows[0] ?? {};
    const ticketOps = ticketOpsRes.rows[0] ?? {};
    const totalCapacity = Number(capacity.total_capacity || 0);
    const issuedTickets = Number(ticketOps.issued_tickets || 0);
    const checkedInTickets = Number(ticketOps.checked_in_tickets || 0);
    const validTickets = Number(ticketOps.valid_tickets || 0);
    const validCheckinDenominator = checkedInTickets + validTickets;

    return {
      overall: {
        ...rawOverall,
        subscription_cost: allocatedSubscriptionCost,
        period_subscription_cost: subscriptionCost,
        total_costs: allocatedSubscriptionCost,
        net_revenue: netRevenue,
        net_margin_rate: overallGross > 0 ? Math.round((netRevenue / overallGross) * 1000) / 10 : 0,
      },
      by_event: byEvent,
      daily_revenue: dailyRevenue,
      ticket_tiers: ticketTiers,
      applied_date_range: appliedDateRange,
      dashboard: {
        ...dashboard,
        ...capacity,
        ...ticketOps,
        valid_tickets_total: validCheckinDenominator,
        occupancy_rate: totalCapacity > 0 ? (validCheckinDenominator / totalCapacity) * 100 : 0,
        checkin_rate: validCheckinDenominator > 0 ? (checkedInTickets / validCheckinDenominator) * 100 : 0,
        next_event: nextEventRes.rows[0] || null,
      },
      subscription: {
        current_plan: currentPlanRes.rows[0] || null,
        period_subscription_cost: subscriptionCost,
        allocated_subscription_cost: allocatedSubscriptionCost,
      },
    };
  }
  // ─── Ticket Sales Analytics ───────────────────────────────────────────────

  /**
   * Ticket sales analytics for an organizer:
   * - Overall totals (tickets sold, revenue, avg ticket price)
   * - Sales by ticket type (quantity sold, revenue, occupancy rate)
   * - Sales by event (occupancy rate)
   * - Daily sales trend (for chart)
   */
  async getTicketSalesAnalytics(organizerId, { eventId, dateFrom, dateTo } = {}) {
    let effectiveDateFrom = dateFrom || null;
    let effectiveDateTo = dateTo || null;
    let appliedDateRange = null;

    if (!effectiveDateFrom && !effectiveDateTo) {
      const formatVnYmd = (value) => {
        if (!value) return null;
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return null;
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Ho_Chi_Minh',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      };

      const boundsRes = eventId
        ? await db.query(
            `
            SELECT
              (
                SELECT MIN(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED')
                  AND EXISTS (
                    SELECT 1
                    FROM order_items oi
                    JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                    JOIN event_sessions es ON es.id = tt.event_session_id
                    WHERE oi.order_id = o.id
                      AND es.event_id = $2
                  )
              ) AS first_sale_at,
              (
                SELECT MAX(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED')
                  AND EXISTS (
                    SELECT 1
                    FROM order_items oi
                    JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                    JOIN event_sessions es ON es.id = tt.event_session_id
                    WHERE oi.order_id = o.id
                      AND es.event_id = $2
                  )
              ) AS last_sale_at,
              COALESCE(time_summary.start_time, e.start_time, e.created_at) AS event_start_at,
              COALESCE(
                time_summary.end_time,
                e.end_time,
                COALESCE(time_summary.start_time, e.start_time) + INTERVAL '4 hours'
              ) AS event_end_at
            FROM events e
            LEFT JOIN LATERAL (
              SELECT MIN(es.start_time) AS start_time, MAX(es.end_time) AS end_time
              FROM event_sessions es
              WHERE es.event_id = e.id
            ) time_summary ON true
            WHERE e.id = $2
              AND e.organizer_id = $1
              AND e.deleted_at IS NULL
            LIMIT 1
            `,
            [organizerId, eventId],
          )
        : await db.query(
            `
            SELECT
              (
                SELECT MIN(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED')
              ) AS first_sale_at,
              (
                SELECT MAX(o.created_at)
                FROM orders o
                WHERE o.organizer_id = $1
                  AND o.status IN ('PAID', 'CONFIRMED')
              ) AS last_sale_at,
              (
                SELECT MIN(e.created_at)
                FROM events e
                WHERE e.organizer_id = $1
                  AND e.deleted_at IS NULL
              ) AS event_start_at,
              GREATEST(
                COALESCE((
                  SELECT MAX(o.created_at)
                  FROM orders o
                  WHERE o.organizer_id = $1
                    AND o.status IN ('PAID', 'CONFIRMED')
                ), NOW()),
                NOW()
              ) AS event_end_at
            `,
            [organizerId],
          );

      const bounds = boundsRes.rows[0];
      if (bounds) {
        const rawFrom = bounds.first_sale_at || bounds.event_start_at || new Date();
        let rawToCandidate = bounds.last_sale_at || bounds.event_end_at || new Date();
        if (bounds.last_sale_at && bounds.event_end_at) {
          rawToCandidate =
            new Date(bounds.last_sale_at) > new Date(bounds.event_end_at)
              ? bounds.last_sale_at
              : bounds.event_end_at;
        }
        const fromDateObj = new Date(rawFrom);
        const toDateObj = new Date(rawToCandidate);
        const normalizedTo =
          !Number.isNaN(fromDateObj.getTime()) &&
          !Number.isNaN(toDateObj.getTime()) &&
          toDateObj < fromDateObj
            ? fromDateObj
            : toDateObj;

        const fromYmd = formatVnYmd(fromDateObj);
        const toYmd = formatVnYmd(normalizedTo) || fromYmd;

        if (fromYmd && toYmd) {
          effectiveDateFrom = `${fromYmd}T00:00:00.000+07:00`;
          effectiveDateTo = `${toYmd}T23:59:59.999+07:00`;
          appliedDateRange = {
            date_from: effectiveDateFrom,
            date_to: effectiveDateTo,
            from_date: fromYmd,
            to_date: toYmd,
          };
        }
      }
    }

    const baseConditions = ['o.organizer_id = $1', "o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')"];
    const params = [organizerId];
    let idx = 2;

    if (eventId) {
      baseConditions.push(`ev_ref.event_id = $${idx}`);
      params.push(eventId);
      idx += 1;
    }
    if (effectiveDateFrom) {
      baseConditions.push(`o.created_at >= $${idx}`);
      params.push(effectiveDateFrom);
      idx += 1;
    }
    if (effectiveDateTo) {
      baseConditions.push(`o.created_at <= $${idx}`);
      params.push(effectiveDateTo);
      idx += 1;
    }

    const whereClause = baseConditions.join(' AND ');

    // Overall totals (post-discount, post-refund; excludes REFUNDED/CANCELLED tickets)
    const overallRes = await db.query(
      `
      WITH filtered_orders AS (
        SELECT o.id, GREATEST(0, o.total_amount - COALESCE(o.refunded_amount, 0)) AS net_amount
        FROM orders o
        JOIN LATERAL (
          SELECT es_inner.event_id
          FROM order_items oi_inner
          JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
          JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
          WHERE oi_inner.order_id = o.id
          LIMIT 1
        ) ev_ref ON true
        WHERE ${whereClause}
      ),
      ticket_cnt AS (
        SELECT COUNT(*)::int AS active_tickets
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        WHERE oi.order_id IN (SELECT id FROM filtered_orders)
          AND t.status NOT IN ('REFUNDED', 'CANCELLED')
      )
      SELECT
        (SELECT active_tickets FROM ticket_cnt) AS total_tickets_sold,
        COALESCE(SUM(net_amount), 0)::numeric AS total_revenue,
        COALESCE(
          CASE WHEN (SELECT active_tickets FROM ticket_cnt) > 0
            THEN SUM(net_amount) / (SELECT active_tickets FROM ticket_cnt)
            ELSE 0
          END, 0
        )::numeric AS avg_ticket_price,
        COUNT(DISTINCT id)::int AS total_orders
      FROM filtered_orders
      `,
      params,
    );

    // Sales by ticket type
    const byTicketTypeRes = await db.query(
      `
      SELECT
        tt.id                                                  AS ticket_type_id,
        tt.name                                                AS ticket_type_name,
        tt.price                                               AS unit_price,
        tt.quantity                                            AS capacity,
        e.title                                                AS event_title,
        es.session_name                                        AS session_name,
        COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::int AS sold_quantity,
        COALESCE(SUM(oi.final_price) FILTER (WHERE o.id IS NOT NULL), 0)::numeric AS revenue,
        CASE WHEN tt.quantity > 0
          THEN ROUND((COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::numeric / tt.quantity) * 100, 1)
          ELSE 0
        END                                                    AS occupancy_rate
      FROM ticket_types tt
      JOIN event_sessions es ON es.id = tt.event_session_id
      JOIN events e ON e.id = es.event_id
      LEFT JOIN order_items oi ON oi.ticket_type_id = tt.id
      LEFT JOIN orders o ON o.id = oi.order_id
        AND o.organizer_id = $1
        AND o.status IN ('PAID', 'CONFIRMED')
        ${eventId ? `AND EXISTS (
          SELECT 1 FROM order_items oi2
          JOIN ticket_types tt2 ON tt2.id = oi2.ticket_type_id
          JOIN event_sessions es2 ON es2.id = tt2.event_session_id
          WHERE oi2.order_id = o.id AND es2.event_id = $${params.indexOf(eventId) + 1}
        )` : ''}
        ${effectiveDateFrom ? `AND o.created_at >= $${params.indexOf(effectiveDateFrom) + 1}` : ''}
        ${effectiveDateTo   ? `AND o.created_at <= $${params.indexOf(effectiveDateTo) + 1}`   : ''}
      WHERE e.organizer_id = $1
        AND e.deleted_at IS NULL
        ${eventId ? `AND e.id = $${params.indexOf(eventId) + 1}` : ''}
      GROUP BY tt.id, tt.name, tt.price, tt.quantity, e.title, es.session_name
      ORDER BY sold_quantity DESC
      `,
      params,
    );

    // Sales by event (occupancy)
    const byEventRes = await db.query(
      `
      SELECT
        e.id                                                   AS event_id,
        e.title                                                AS event_title,
        e.status                                               AS event_status,
        e.start_time,
        COALESCE(
          (SELECT SUM(tt2.quantity)
           FROM ticket_types tt2
           JOIN event_sessions es2 ON es2.id = tt2.event_session_id
           WHERE es2.event_id = e.id), 0
        )::int                                                 AS total_capacity,
        COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::int AS sold_quantity,
        COALESCE(SUM(oi.final_price) FILTER (WHERE o.id IS NOT NULL), 0)::numeric AS revenue,
        COUNT(DISTINCT o.id)::int                              AS total_orders
      FROM events e
      LEFT JOIN event_sessions es ON es.id = (
        SELECT es2.id FROM event_sessions es2 WHERE es2.event_id = e.id LIMIT 1
      )
      LEFT JOIN ticket_types tt ON tt.event_session_id IN (
        SELECT id FROM event_sessions WHERE event_id = e.id
      )
      LEFT JOIN order_items oi ON oi.ticket_type_id = tt.id
      LEFT JOIN orders o ON o.id = oi.order_id
        AND o.organizer_id = $1
        AND o.status IN ('PAID', 'CONFIRMED')
        ${effectiveDateFrom ? `AND o.created_at >= $${params.indexOf(effectiveDateFrom) + 1}` : ''}
        ${effectiveDateTo   ? `AND o.created_at <= $${params.indexOf(effectiveDateTo) + 1}`   : ''}
      WHERE e.organizer_id = $1
        AND e.deleted_at IS NULL
        ${eventId ? `AND e.id = $${params.indexOf(eventId) + 1}` : ''}
      GROUP BY e.id, e.title, e.status, e.start_time
      ORDER BY sold_quantity DESC
      `,
      params,
    );

    // Daily sales trend
    const dailyParams = [organizerId];
    const dailyFrom = effectiveDateFrom || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const dailyTo   = effectiveDateTo   || new Date().toISOString();
    dailyParams.push(dailyFrom, dailyTo);
    if (eventId) dailyParams.push(eventId);

    const dailyRes = await db.query(
      `
      SELECT
        DATE(o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')     AS day,
        COUNT(DISTINCT o.id)::int                              AS orders,
        COALESCE(SUM(oi.quantity), 0)::int                     AS tickets_sold,
        COALESCE(SUM(oi.final_price), 0)::numeric              AS revenue
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      WHERE o.organizer_id = $1
        AND o.status IN ('PAID', 'CONFIRMED')
        AND o.created_at >= $2
        AND o.created_at <= $3
        ${eventId ? `AND ev_ref.event_id = $4` : ''}
      GROUP BY day
      ORDER BY day ASC
      `,
      dailyParams,
    );

    // Ticket breakdown by source & lifecycle status (Decision 2.10)
    const breakdownRes = await db.query(
      `
      SELECT
        COUNT(t.id)::int                                                       AS total_tickets_issued,
        COUNT(t.id) FILTER (WHERE t.status IN ('VALID', 'USED'))::int          AS valid_tickets,
        COUNT(t.id) FILTER (WHERE t.status = 'CANCELLED')::int                 AS cancelled_tickets,
        COUNT(t.id) FILTER (WHERE t.checked_in_at IS NOT NULL)::int            AS checked_in_tickets,
        COUNT(t.id) FILTER (WHERE t.ticket_source = 'STANDARD')::int           AS standard_tickets,
        COUNT(t.id) FILTER (WHERE t.ticket_source = 'FREE')::int               AS free_tickets,
        COUNT(t.id) FILTER (WHERE t.ticket_source = 'FULLY_DISCOUNTED')::int   AS fully_discounted_tickets,
        COUNT(t.id) FILTER (WHERE t.ticket_source = 'COMPLIMENTARY')::int      AS complimentary_tickets,
        COALESCE(SUM(t.discount_allocated), 0)::numeric                        AS total_discount_amount
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      JOIN LATERAL (
        SELECT es_inner.event_id
        FROM order_items oi_inner
        JOIN ticket_types tt_inner ON tt_inner.id = oi_inner.ticket_type_id
        JOIN event_sessions es_inner ON es_inner.id = tt_inner.event_session_id
        WHERE oi_inner.order_id = o.id
        LIMIT 1
      ) ev_ref ON true
      WHERE ${whereClause}
      `,
      params,
    );

    // Compute occupancy per event
    const byEvent = byEventRes.rows.map((ev) => ({
      ...ev,
      occupancy_rate: ev.total_capacity > 0
        ? Math.round((ev.sold_quantity / ev.total_capacity) * 100)
        : 0,
    }));

    return {
      overall: {
        ...(overallRes.rows[0] ?? {
          total_tickets_sold: 0,
          total_revenue:      0,
          avg_ticket_price:   0,
          total_orders:       0,
        }),
        ticket_breakdown: breakdownRes.rows[0] ?? {
          total_tickets_issued: 0,
          valid_tickets: 0,
          cancelled_tickets: 0,
          checked_in_tickets: 0,
          standard_tickets: 0,
          free_tickets: 0,
          fully_discounted_tickets: 0,
          complimentary_tickets: 0,
          total_discount_amount: 0,
        },
      },
      by_ticket_type: byTicketTypeRes.rows,
      by_event:        byEvent,
      daily_sales:     dailyRes.rows,
      applied_date_range: appliedDateRange,
    };
  }
}

module.exports = new OrganizerOrdersRepository();
