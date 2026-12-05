const db = require('../../infrastructure/database/db.client');

class ReschedulingRepository {
  async findOrganizerByUserId(userId, client = db) {
    const { rows } = await client.query(
      `SELECT id, user_id, organization_name, business_email, status
       FROM organizers
       WHERE user_id = $1 AND status = 'ACTIVE'
       LIMIT 1`,
      [userId],
    );
    return rows[0] || null;
  }

  async findEventForOrganizer(eventId, organizerId, client = db, forUpdate = false) {
    const lock = forUpdate ? 'FOR UPDATE' : '';
    const { rows } = await client.query(
      `SELECT e.*,
              (SELECT COUNT(DISTINCT o.id) FILTER (WHERE o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED'))::int
               FROM orders o
               JOIN order_items oi ON oi.order_id = o.id
               JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               JOIN event_sessions es ON es.id = tt.event_session_id
               WHERE es.event_id = e.id) AS paid_orders_count,
              (SELECT COUNT(DISTINCT t.id) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED'))::int
               FROM tickets t
               JOIN event_sessions es ON es.id = t.event_session_id
               WHERE es.event_id = e.id) AS total_sold_tickets
       FROM events e
       WHERE e.id = $1 AND e.organizer_id = $2 AND e.deleted_at IS NULL
       ${lock}`,
      [eventId, organizerId],
    );
    return rows[0] || null;
  }

  async findEventSessionsWithStats(eventId, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        es.id,
        es.event_id,
        es.venue_id,
        es.seat_map_id,
        es.session_name,
        es.start_time,
        es.end_time,
        es.checkin_start_time,
        es.status,
        v.name AS venue_name,
        v.address_line AS venue_address,
        v.district AS venue_district,
        v.city AS venue_city,
        sm.name AS seat_map_name,
        sm.layout_type AS seat_map_layout_type,
        COALESCE(tt_agg.ticket_types, '[]'::json) AS ticket_types,
        COALESCE(tt_agg.total_capacity, 0)::int AS total_capacity,
        COALESCE(tk_stats.sold_tickets_count, 0)::int AS sold_tickets_count,
        COALESCE(tk_stats.valid_tickets_count, 0)::int AS valid_tickets_count,
        COALESCE(tk_stats.orders_count, 0)::int AS orders_count,
        COALESCE(tk_stats.customers_count, 0)::int AS customers_count,
        COALESCE(tk_stats.customer_keys, '[]'::json) AS customer_keys,
        GREATEST(COALESCE(tt_agg.total_capacity, 0) - COALESCE(tk_stats.sold_tickets_count, 0), 0)::int AS remaining_tickets_count,
        active_lock.reschedule_request_id AS active_reschedule_request_id,
        active_lock.request_status AS active_reschedule_status
      FROM event_sessions es
      LEFT JOIN venues v ON v.id = es.venue_id
      LEFT JOIN seat_maps sm ON sm.id = es.seat_map_id
      LEFT JOIN LATERAL (
        SELECT
          json_agg(
            json_build_object(
              'id', tt.id,
              'name', tt.name,
              'price', tt.price,
              'quantity', tt.quantity,
              'is_seated', tt.is_seated
            )
            ORDER BY tt.price ASC, tt.name ASC
          ) AS ticket_types,
          COALESCE(SUM(tt.quantity), 0)::int AS total_capacity
        FROM ticket_types tt
        WHERE tt.event_session_id = es.id
      ) tt_agg ON true
      LEFT JOIN LATERAL (
        SELECT
          COUNT(DISTINCT t.id) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED'))::int AS sold_tickets_count,
          COUNT(DISTINCT t.id) FILTER (WHERE t.status = 'VALID')::int AS valid_tickets_count,
          COUNT(DISTINCT o.id) FILTER (WHERE o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') AND t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED'))::int AS orders_count,
          COUNT(DISTINCT COALESCE(o.user_id::text, NULLIF(LOWER(TRIM(o.buyer_email)), ''), NULLIF(LOWER(TRIM(t.attendee_email)), ''))) FILTER (WHERE o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') AND t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED'))::int AS customers_count,
          COALESCE(
            json_agg(
              DISTINCT COALESCE(o.user_id::text, NULLIF(LOWER(TRIM(o.buyer_email)), ''), NULLIF(LOWER(TRIM(t.attendee_email)), ''))
            ) FILTER (WHERE o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') AND t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED')),
            '[]'::json
          ) AS customer_keys
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        WHERE t.event_session_id = es.id
      ) tk_stats ON true
      LEFT JOIN LATERAL (
        SELECT
          rsi.reschedule_request_id,
          rr.status AS request_status
        FROM event_reschedule_session_items rsi
        JOIN event_reschedule_requests rr ON rr.id = rsi.reschedule_request_id
        WHERE rsi.event_session_id = es.id
          AND rsi.is_active_lock = TRUE
        LIMIT 1
      ) active_lock ON true
      WHERE es.event_id = $1
      ORDER BY es.start_time ASC
      `,
      [eventId],
    );
    return rows;
  }

  async lockSessionsByIds(eventId, sessionIds, client) {
    const { rows } = await client.query(
      `SELECT es.*,
              v.name AS venue_name,
              v.address_line AS venue_address,
              v.district AS venue_district,
              v.city AS venue_city
       FROM event_sessions es
       LEFT JOIN venues v ON v.id = es.venue_id
       WHERE es.event_id = $1
         AND es.id = ANY($2::uuid[])
       ORDER BY es.id ASC
       FOR UPDATE OF es`,
      [eventId, sessionIds],
    );
    return rows;
  }

  async findActiveLockedSessionIds(sessionIds, client = db) {
    const { rows } = await client.query(
      `SELECT rsi.event_session_id, rsi.reschedule_request_id, rr.status
       FROM event_reschedule_session_items rsi
       JOIN event_reschedule_requests rr ON rr.id = rsi.reschedule_request_id
       WHERE rsi.event_session_id = ANY($1::uuid[])
         AND rsi.is_active_lock = TRUE`,
      [sessionIds],
    );
    return rows;
  }

  async getAggregateImpactForSessions(sessionIds, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        COUNT(DISTINCT t.id) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED') AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED'))::int AS affected_tickets_count,
        COUNT(DISTINCT o.id) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED') AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED'))::int AS affected_orders_count,
        COUNT(DISTINCT COALESCE(o.user_id::text, NULLIF(LOWER(TRIM(o.buyer_email)), ''), NULLIF(LOWER(TRIM(t.attendee_email)), ''))) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED') AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED'))::int AS affected_customers_count
      FROM tickets t
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = oi.order_id
      WHERE t.event_session_id = ANY($1::uuid[])
      `,
      [sessionIds],
    );
    return rows[0] || {
      affected_tickets_count: 0,
      affected_orders_count: 0,
      affected_customers_count: 0,
    };
  }

  async findVenueByIdForOrganizer(venueId, organizerId, client = db) {
    const { rows } = await client.query(
      `SELECT id, organizer_id, name, country, city, district, ward, address_line
       FROM venues
       WHERE id = $1 AND (organizer_id = $2 OR organizer_id IS NULL) AND deleted_at IS NULL
       LIMIT 1`,
      [venueId, organizerId],
    );
    return rows[0] || null;
  }

  async findSeatMapForVenue(seatMapId, venueId, organizerId, eventId, client = db) {
    const { rows } = await client.query(
      `SELECT sm.*, v.organizer_id AS venue_organizer_id
       FROM seat_maps sm
       JOIN venues v ON v.id = sm.venue_id
       WHERE sm.id = $1
         AND sm.deleted_at IS NULL
         AND v.deleted_at IS NULL
         AND ($2::uuid IS NULL OR sm.venue_id = $2::uuid)
         AND (v.organizer_id = $3 OR v.organizer_id IS NULL OR sm.event_id = $4)
       LIMIT 1`,
      [seatMapId, venueId || null, organizerId, eventId || null],
    );
    return rows[0] || null;
  }

  async analyzeSeatCompatibility(sessionId, newVenueId, newSeatMapId, client = db) {
    const { rows: [sessionInfo] } = await client.query(
      `SELECT es.id, es.event_id, es.venue_id, es.seat_map_id,
              COALESCE((SELECT SUM(tt.quantity) FROM ticket_types tt WHERE tt.event_session_id = es.id), 0)::int AS total_ticket_capacity
       FROM event_sessions es
       WHERE es.id = $1`,
      [sessionId],
    );

    const { rows: soldSeats } = await client.query(
      `SELECT
         t.id AS ticket_id,
         t.ticket_code,
         t.session_seat_id,
         ss.seat_id AS old_seat_id,
         s.row_label,
         s.seat_number,
         sz.name AS zone_name,
         st.name AS seat_type_name
       FROM tickets t
       JOIN order_items oi ON oi.id = t.order_item_id
       JOIN orders o ON o.id = oi.order_id
       JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
       JOIN seats s ON s.id = ss.seat_id
       LEFT JOIN seat_zones sz ON sz.id = s.zone_id
       LEFT JOIN seat_types st ON st.id = s.seat_type_id
       WHERE t.event_session_id = $1
         AND t.status = 'VALID'
         AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')`,
      [sessionId],
    );

    const { rows: [soldGaCountRow] } = await client.query(
      `SELECT COUNT(DISTINCT t.id)::int AS count
       FROM tickets t
       JOIN order_items oi ON oi.id = t.order_item_id
       JOIN orders o ON o.id = oi.order_id
       WHERE t.event_session_id = $1
         AND t.status = 'VALID'
         AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')`,
      [sessionId],
    );
    const totalSoldTickets = soldGaCountRow?.count || 0;

    const venueChanged = Boolean(newVenueId && String(newVenueId) !== String(sessionInfo?.venue_id));
    const seatMapChanged = Boolean(
      newSeatMapId !== undefined &&
      String(newSeatMapId || '') !== String(sessionInfo?.seat_map_id || ''),
    );

    if (!venueChanged && !seatMapChanged) {
      return {
        venue_changed: false,
        seat_map_changed: false,
        compatible: true,
        requires_customer_choice: false,
        sold_seats_count: soldSeats.length,
        total_sold_tickets: totalSoldTickets,
        exact_preserved_count: soldSeats.length,
        unmatched_seats: [],
        capacity_ok: true,
      };
    }

    if (!newSeatMapId) {
      if (soldSeats.length > 0) {
        return {
          venue_changed: venueChanged,
          seat_map_changed: seatMapChanged,
          compatible: false,
          requires_customer_choice: true,
          reason: 'Phiên này đã bán vé có chọn ghế, nhưng địa điểm mới chưa có sơ đồ ghế tương thích. Khách hàng sẽ cần chọn phương án hoặc yêu cầu hoàn tiền.',
          sold_seats_count: soldSeats.length,
          total_sold_tickets: totalSoldTickets,
          exact_preserved_count: 0,
          unmatched_seats: soldSeats.map((s) => ({
            ticket_id: s.ticket_id,
            ticket_code: s.ticket_code,
            old_label: `${s.row_label}${s.seat_number}`,
            zone_name: s.zone_name || null,
            suggestions: [],
          })),
          capacity_ok: true,
        };
      }
      return {
        venue_changed: venueChanged,
        seat_map_changed: seatMapChanged,
        compatible: true,
        requires_customer_choice: false,
        sold_seats_count: 0,
        total_sold_tickets: totalSoldTickets,
        exact_preserved_count: 0,
        unmatched_seats: [],
        capacity_ok: true,
      };
    }

    const { rows: newSeats } = await client.query(
      `SELECT s.id AS seat_id, s.row_label, s.seat_number, sz.name AS zone_name, st.name AS seat_type_name
       FROM seats s
       LEFT JOIN seat_zones sz ON sz.id = s.zone_id
       LEFT JOIN seat_types st ON st.id = s.seat_type_id
       WHERE s.seat_map_id = $1
         AND COALESCE(s.is_disabled, false) = false
       ORDER BY s.row_label ASC, s.seat_number ASC`,
      [newSeatMapId],
    );

    const { rows: [smRow] } = await client.query(
      `SELECT config FROM seat_maps WHERE id = $1`,
      [newSeatMapId],
    );
    const standingAreas = smRow?.config?.standingAreas || smRow?.config?.standing_areas || [];
    const standingCap = Array.isArray(standingAreas)
      ? standingAreas.reduce((sum, sa) => sum + Number(sa?.capacity || 0), 0)
      : 0;
    const totalNewCapacity = newSeats.length + standingCap;
    const capacityOk = totalNewCapacity >= totalSoldTickets;

    const newByLabel = new Map();
    for (const ns of newSeats) {
      const key = `${String(ns.row_label).trim().toUpperCase()}:${String(ns.seat_number).trim().toUpperCase()}`;
      newByLabel.set(key, ns);
    }

    const usedSuggestionIds = new Set();
    const matched = [];
    const unmatched = [];

    for (const sold of soldSeats) {
      const key = `${String(sold.row_label).trim().toUpperCase()}:${String(sold.seat_number).trim().toUpperCase()}`;
      const exact = newByLabel.get(key);
      if (exact && !usedSuggestionIds.has(exact.seat_id)) {
        usedSuggestionIds.add(exact.seat_id);
        matched.push({
          ticket_id: sold.ticket_id,
          ticket_code: sold.ticket_code,
          old_label: `${sold.row_label}${sold.seat_number}`,
          new_seat_id: exact.seat_id,
          new_label: `${exact.row_label}${exact.seat_number}`,
          same_zone: !sold.zone_name || !exact.zone_name || sold.zone_name === exact.zone_name,
        });
      } else {
        // Suggest up to 3 equivalent available seats (prefer same zone, then same row)
        const suggestions = newSeats
          .filter((ns) => !usedSuggestionIds.has(ns.seat_id))
          .sort((a, b) => {
            const aZone = sold.zone_name && a.zone_name === sold.zone_name ? 0 : 1;
            const bZone = sold.zone_name && b.zone_name === sold.zone_name ? 0 : 1;
            if (aZone !== bZone) return aZone - bZone;
            const aRow = a.row_label === sold.row_label ? 0 : 1;
            const bRow = b.row_label === sold.row_label ? 0 : 1;
            return aRow - bRow;
          })
          .slice(0, 3)
          .map((ns) => ({
            seat_id: ns.seat_id,
            label: `${ns.row_label}${ns.seat_number}`,
            zone_name: ns.zone_name || null,
          }));
        suggestions.forEach((sg) => usedSuggestionIds.add(sg.seat_id));
        unmatched.push({
          ticket_id: sold.ticket_id,
          ticket_code: sold.ticket_code,
          old_label: `${sold.row_label}${sold.seat_number}`,
          zone_name: sold.zone_name || null,
          suggestions,
        });
      }
    }

    const requiresChoice = soldSeats.length > 0 && (unmatched.length > 0 || matched.some((m) => !m.same_zone) || !capacityOk);

    return {
      venue_changed: venueChanged,
      seat_map_changed: seatMapChanged,
      compatible: capacityOk && unmatched.length === 0,
      requires_customer_choice: requiresChoice,
      capacity_ok: capacityOk,
      new_seat_map_capacity: totalNewCapacity,
      sold_seats_count: soldSeats.length,
      total_sold_tickets: totalSoldTickets,
      exact_preserved_count: matched.length,
      matched_seats: matched,
      unmatched_seats: unmatched,
      reason: !capacityOk
        ? `Sức chứa sơ đồ mới (${totalNewCapacity}) nhỏ hơn số vé đã bán (${totalSoldTickets}).`
        : unmatched.length > 0
          ? `${unmatched.length} ghế đã bán không khớp chính xác trên sơ đồ mới; đã đề xuất ghế tương đương hoặc khách hàng có thể yêu cầu hoàn tiền.`
          : null,
    };
  }

  async findSessionConflictExcludingSessions({ venueId, seatMapId = null, startTime, endTime, excludeSessionIds = [] }, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        es.id AS session_id,
        es.session_name,
        es.venue_id,
        es.seat_map_id,
        es.start_time,
        es.end_time,
        e.id AS event_id,
        e.title AS event_title,
        (es.venue_id = $1::uuid) AS venue_conflict,
        ($2::uuid IS NOT NULL AND es.seat_map_id = $2::uuid) AS seat_map_conflict
      FROM event_sessions es
      JOIN events e ON e.id = es.event_id
      WHERE e.deleted_at IS NULL
        AND e.status NOT IN ('DRAFT', 'CANCELLED')
        AND COALESCE(es.status::text, 'UPCOMING') != 'CANCELLED'
        AND (cardinality($5::uuid[]) = 0 OR NOT (es.id = ANY($5::uuid[])))
        AND (
          es.venue_id = $1::uuid
          OR ($2::uuid IS NOT NULL AND es.seat_map_id = $2::uuid)
        )
        AND es.start_time < $4::timestamptz
        AND es.end_time > $3::timestamptz
      LIMIT 1
      `,
      [venueId, seatMapId || null, startTime, endTime, excludeSessionIds],
    );
    return rows[0] || null;
  }

  async createRescheduleRequest(data, client) {
    const { rows } = await client.query(
      `INSERT INTO event_reschedule_requests (
        event_id, organizer_id, requested_by, scope, status,
        reason_code, reason_note, commitment_accepted, commitment_accepted_at,
        affected_sessions_count, affected_tickets_count, affected_orders_count, affected_customers_count,
        previous_event_start_time, previous_event_end_time,
        new_event_start_time, new_event_end_time, audit_trail
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)
      RETURNING *`,
      [
        data.event_id,
        data.organizer_id,
        data.requested_by,
        data.scope,
        data.status || 'PENDING_REVIEW',
        data.reason_code,
        data.reason_note,
        Boolean(data.commitment_accepted),
        data.commitment_accepted_at || new Date(),
        data.affected_sessions_count,
        data.affected_tickets_count,
        data.affected_orders_count,
        data.affected_customers_count,
        data.previous_event_start_time,
        data.previous_event_end_time,
        data.new_event_start_time,
        data.new_event_end_time,
        JSON.stringify(data.audit_trail || []),
      ],
    );
    return rows[0];
  }

  async createRescheduleSessionItem(data, client) {
    const { rows } = await client.query(
      `INSERT INTO event_reschedule_session_items (
        reschedule_request_id, event_id, event_session_id, session_name,
        old_start_time, old_end_time, old_checkin_start_time,
        new_start_time, new_end_time, new_checkin_start_time,
        venue_changed, old_venue_id, new_venue_id,
        old_seat_map_id, new_seat_map_id, seat_compatibility,
        previous_session_status, previous_sales_paused,
        affected_tickets_count, affected_orders_count, affected_customers_count,
        is_active_lock
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,TRUE)
      RETURNING *`,
      [
        data.reschedule_request_id,
        data.event_id,
        data.event_session_id,
        data.session_name || null,
        data.old_start_time,
        data.old_end_time,
        data.old_checkin_start_time || null,
        data.new_start_time,
        data.new_end_time,
        data.new_checkin_start_time || null,
        Boolean(data.venue_changed),
        data.old_venue_id || null,
        data.new_venue_id || null,
        data.old_seat_map_id || null,
        data.new_seat_map_id || null,
        JSON.stringify(data.seat_compatibility || {}),
        data.previous_session_status || 'UPCOMING',
        Boolean(data.previous_sales_paused),
        data.affected_tickets_count || 0,
        data.affected_orders_count || 0,
        data.affected_customers_count || 0,
      ],
    );
    return rows[0];
  }

  async findRequestsByEvent(eventId, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        rr.*,
        e.sales_status AS event_sales_status,
        e.sales_blocks AS event_sales_blocks,
        u_req.full_name AS requested_by_name,
        u_rev.full_name AS reviewed_by_name,
        COALESCE(items.items, '[]'::json) AS session_items,
        COALESCE(resp.stats, '{}'::json) AS response_stats,
        COALESCE(ref.stats, '{}'::json) AS refund_stats,
        COALESCE(inv.stats, '{}'::json) AS inventory_stats,
        COALESCE(pending_ord.orders, '[]'::json) AS pending_orders
      FROM event_reschedule_requests rr
      JOIN events e ON e.id = rr.event_id
      LEFT JOIN users u_req ON u_req.id = rr.requested_by
      LEFT JOIN users u_rev ON u_rev.id = rr.reviewed_by
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', rsi.id,
            'event_session_id', rsi.event_session_id,
            'session_name', rsi.session_name,
            'session_status', es.status,
            'old_start_time', rsi.old_start_time,
            'old_end_time', rsi.old_end_time,
            'new_start_time', rsi.new_start_time,
            'new_end_time', rsi.new_end_time,
            'venue_changed', rsi.venue_changed,
            'old_venue_id', rsi.old_venue_id,
            'old_venue_name', ov.name,
            'new_venue_id', rsi.new_venue_id,
            'new_venue_name', nv.name,
            'old_seat_map_id', rsi.old_seat_map_id,
            'new_seat_map_id', rsi.new_seat_map_id,
            'seat_compatibility', rsi.seat_compatibility,
            'affected_tickets_count', rsi.affected_tickets_count,
            'affected_orders_count', rsi.affected_orders_count,
            'affected_customers_count', rsi.affected_customers_count,
            'is_active_lock', rsi.is_active_lock,
            'applied_at', rsi.applied_at
          )
          ORDER BY rsi.old_start_time ASC
        ) AS items
        FROM event_reschedule_session_items rsi
        LEFT JOIN event_sessions es ON es.id = rsi.event_session_id
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rsi.reschedule_request_id = rr.id
      ) items ON true
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'total', COUNT(*)::int,
          'pending', COUNT(*) FILTER (WHERE rtr.response_status = 'PENDING')::int,
          'accepted', COUNT(*) FILTER (WHERE rtr.response_status = 'ACCEPTED')::int,
          'refund_requested', COUNT(*) FILTER (WHERE rtr.response_status = 'REFUND_REQUESTED')::int,
          'expired', COUNT(*) FILTER (WHERE rtr.response_status = 'EXPIRED')::int,
          'notified', COUNT(*) FILTER (WHERE rtr.notified_at IS NOT NULL)::int
        ) AS stats
        FROM event_reschedule_ticket_responses rtr
        WHERE rtr.reschedule_request_id = rr.id
      ) resp ON true
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'total', COUNT(*)::int,
          'open', COUNT(*) FILTER (WHERE rf.status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED'))::int,
          'failed', COUNT(*) FILTER (WHERE rf.status = 'FAILED')::int,
          'refunded', COUNT(*) FILTER (WHERE rf.status = 'REFUNDED')::int
        ) AS stats
        FROM refund_requests rf
        WHERE rf.reschedule_request_id = rr.id
      ) ref ON true
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'total_capacity', COALESCE((
            SELECT SUM(tt.quantity)::int
            FROM ticket_types tt
            JOIN event_reschedule_session_items rsi_tt ON rsi_tt.event_session_id = tt.event_session_id
            WHERE rsi_tt.reschedule_request_id = rr.id
          ), 0),
          'reserved_tickets', COUNT(DISTINCT t.id) FILTER (
            WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED')
              AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
          )::int,
          'refunded_tickets', COUNT(DISTINCT t.id) FILTER (
            WHERE t.status IN ('REFUNDED', 'CANCELLED')
          )::int
        ) AS stats
        FROM event_reschedule_session_items rsi_inv
        LEFT JOIN tickets t ON t.event_session_id = rsi_inv.event_session_id
        LEFT JOIN order_items oi ON oi.id = t.order_item_id
        LEFT JOIN orders o ON o.id = oi.order_id
        WHERE rsi_inv.reschedule_request_id = rr.id
      ) inv ON true
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'order_id', po.order_id,
            'order_code', po.order_code,
            'customer_name', po.customer_name,
            'customer_email', po.customer_email,
            'customer_phone', po.customer_phone,
            'pending_ticket_count', po.pending_ticket_count,
            'ticket_codes', po.ticket_codes,
            'session_names', po.session_names,
            'response_deadline', po.response_deadline
          )
          ORDER BY po.response_deadline ASC NULLS LAST, po.order_code ASC
        ) AS orders
        FROM (
          SELECT
            o.id AS order_id,
            o.order_code,
            MAX(COALESCE(u_ord.full_name, o.buyer_name, t_ord.attendee_name)) AS customer_name,
            MAX(COALESCE(u_ord.email, o.buyer_email, t_ord.attendee_email)) AS customer_email,
            MAX(o.buyer_phone) AS customer_phone,
            COUNT(rtr_ord.id)::int AS pending_ticket_count,
            array_agg(t_ord.ticket_code ORDER BY t_ord.ticket_code ASC) AS ticket_codes,
            array_agg(DISTINCT COALESCE(rsi_ord.session_name, 'Phiên')) AS session_names,
            MIN(rtr_ord.response_deadline) AS response_deadline
          FROM event_reschedule_ticket_responses rtr_ord
          JOIN orders o ON o.id = rtr_ord.order_id
          JOIN tickets t_ord ON t_ord.id = rtr_ord.ticket_id
          LEFT JOIN users u_ord ON u_ord.id = rtr_ord.customer_id
          LEFT JOIN event_reschedule_session_items rsi_ord ON rsi_ord.id = rtr_ord.reschedule_session_item_id
          WHERE rtr_ord.reschedule_request_id = rr.id
            AND rtr_ord.response_status = 'PENDING'
          GROUP BY o.id, o.order_code
        ) po
      ) pending_ord ON true
      WHERE rr.event_id = $1
      ORDER BY rr.created_at DESC
      `,
      [eventId],
    );
    return rows;
  }

  async findRequestById(requestId, client = db, forUpdate = false) {
    const lock = forUpdate ? 'FOR UPDATE OF rr' : '';
    const { rows } = await client.query(
      `
      SELECT
        rr.*,
        e.title AS event_title,
        e.slug AS event_slug,
        e.banner_url AS event_banner_url,
        e.thumbnail_url AS event_thumbnail_url,
        e.status AS event_status,
        e.sales_status AS event_sales_status,
        e.sales_blocks AS event_sales_blocks,
        e.start_time AS event_start_time,
        e.end_time AS event_end_time,
        o.user_id AS organizer_user_id,
        COALESCE(o.organization_name, u_org.full_name) AS organizer_name,
        COALESCE(o.business_email, u_org.email) AS organizer_email,
        u_req.full_name AS requested_by_name,
        u_rev.full_name AS reviewed_by_name
      FROM event_reschedule_requests rr
      JOIN events e ON e.id = rr.event_id
      JOIN organizers o ON o.id = rr.organizer_id
      LEFT JOIN users u_org ON u_org.id = o.user_id
      LEFT JOIN users u_req ON u_req.id = rr.requested_by
      LEFT JOIN users u_rev ON u_rev.id = rr.reviewed_by
      WHERE rr.id = $1
      ${lock}
      `,
      [requestId],
    );
    return rows[0] || null;
  }

  async findSessionItemsByRequestId(requestId, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        rsi.*,
        ov.name AS old_venue_name,
        ov.address_line AS old_venue_address,
        ov.district AS old_venue_district,
        ov.city AS old_venue_city,
        nv.name AS new_venue_name,
        nv.address_line AS new_venue_address,
        nv.district AS new_venue_district,
        nv.city AS new_venue_city,
        osm.name AS old_seat_map_name,
        nsm.name AS new_seat_map_name
      FROM event_reschedule_session_items rsi
      LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
      LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
      LEFT JOIN seat_maps osm ON osm.id = rsi.old_seat_map_id
      LEFT JOIN seat_maps nsm ON nsm.id = rsi.new_seat_map_id
      WHERE rsi.reschedule_request_id = $1
      ORDER BY rsi.old_start_time ASC
      `,
      [requestId],
    );
    return rows;
  }

  async listAdminRequests({ status = 'ALL', page = 1, limit = 20 }) {
    const offset = (page - 1) * limit;
    const params = [];
    const where = ['e.deleted_at IS NULL'];
    if (status && status !== 'ALL') {
      params.push(status.toUpperCase());
      where.push(`rr.status = $${params.length}`);
    }

    const whereSql = where.join(' AND ');
    const listQuery = `
      SELECT
        rr.*,
        e.title AS event_title,
        e.slug AS event_slug,
        e.banner_url AS event_banner_url,
        e.thumbnail_url AS event_thumbnail_url,
        COALESCE(o.organization_name, u_org.full_name) AS organizer_name,
        COALESCE(o.business_email, u_org.email) AS organizer_email,
        COALESCE(resp.stats, '{}'::json) AS response_stats,
        COALESCE(items.items, '[]'::json) AS session_items
      FROM event_reschedule_requests rr
      JOIN events e ON e.id = rr.event_id
      JOIN organizers o ON o.id = rr.organizer_id
      LEFT JOIN users u_org ON u_org.id = o.user_id
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', rsi.id,
            'event_session_id', rsi.event_session_id,
            'session_name', rsi.session_name,
            'old_start_time', rsi.old_start_time,
            'old_end_time', rsi.old_end_time,
            'new_start_time', rsi.new_start_time,
            'new_end_time', rsi.new_end_time,
            'venue_changed', rsi.venue_changed,
            'old_venue_name', ov.name,
            'new_venue_name', nv.name
          )
          ORDER BY rsi.old_start_time ASC
        ) AS items
        FROM event_reschedule_session_items rsi
        LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
        LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
        WHERE rsi.reschedule_request_id = rr.id
      ) items ON true
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'total', COUNT(*)::int,
          'pending', COUNT(*) FILTER (WHERE rtr.response_status = 'PENDING')::int,
          'accepted', COUNT(*) FILTER (WHERE rtr.response_status = 'ACCEPTED')::int,
          'refund_requested', COUNT(*) FILTER (WHERE rtr.response_status = 'REFUND_REQUESTED')::int,
          'expired', COUNT(*) FILTER (WHERE rtr.response_status = 'EXPIRED')::int
        ) AS stats
        FROM event_reschedule_ticket_responses rtr
        WHERE rtr.reschedule_request_id = rr.id
      ) resp ON true
      WHERE ${whereSql}
      ORDER BY
        CASE WHEN rr.status = 'PENDING_REVIEW' THEN 0 ELSE 1 END,
        rr.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const countQuery = `
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE rr.status = 'PENDING_REVIEW')::int AS pending_review_count,
        COUNT(*) FILTER (WHERE rr.status = 'AWAITING_CUSTOMER_RESPONSE')::int AS awaiting_customer_count,
        COUNT(*) FILTER (WHERE rr.status = 'PROCESSING_REFUNDS')::int AS processing_refunds_count,
        COUNT(*) FILTER (WHERE rr.status = 'COMPLETED')::int AS completed_count,
        COUNT(*) FILTER (WHERE rr.status = 'REJECTED')::int AS rejected_count
      FROM event_reschedule_requests rr
      JOIN events e ON e.id = rr.event_id
      WHERE ${whereSql}
    `;

    const [listRes, countRes] = await Promise.all([
      db.query(listQuery, [...params, limit, offset]),
      db.query(countQuery, params),
    ]);

    return {
      items: listRes.rows,
      summary: countRes.rows[0] || { total: 0 },
    };
  }

  async findTicketResponsesByRequestId(requestId, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        rtr.*,
        rsi.session_name,
        rsi.new_start_time AS session_new_start_time,
        rsi.new_end_time AS session_new_end_time,
        t.ticket_code,
        t.status AS ticket_status,
        t.payable_price,
        o.order_code,
        o.status AS order_status,
        o.user_id AS order_user_id,
        COALESCE(u.full_name, o.buyer_name, t.attendee_name) AS customer_name,
        COALESCE(u.email, o.buyer_email, t.attendee_email) AS resolved_customer_email,
        tt.name AS ticket_type_name,
        rf.status AS refund_status,
        rf.refund_amount AS refund_amount,
        rf.refund_code AS refund_code
      FROM event_reschedule_ticket_responses rtr
      LEFT JOIN event_reschedule_session_items rsi ON rsi.id = rtr.reschedule_session_item_id
      JOIN tickets t ON t.id = rtr.ticket_id
      JOIN orders o ON o.id = rtr.order_id
      LEFT JOIN users u ON u.id = rtr.customer_id
      LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN refund_requests rf ON rf.id = rtr.refund_request_id
      WHERE rtr.reschedule_request_id = $1
      ORDER BY rtr.created_at ASC, t.ticket_code ASC
      `,
      [requestId],
    );
    return rows;
  }

  async findCustomerResponses(userId, filters = {}) {
    const params = [userId];
    const where = ['(rtr.customer_id = $1 OR o.user_id = $1)'];
    if (filters.status && filters.status !== 'ALL') {
      params.push(filters.status.toUpperCase());
      where.push(`rtr.response_status = $${params.length}`);
    }

    const { rows } = await db.query(
      `
      SELECT
        rtr.*,
        rr.scope,
        rr.status AS request_status,
        rr.reason_code,
        rr.reason_note,
        rr.reviewed_at,
        e.title AS event_title,
        e.slug AS event_slug,
        e.banner_url AS event_banner_url,
        e.thumbnail_url AS event_thumbnail_url,
        rsi.session_name,
        rsi.old_start_time,
        rsi.old_end_time,
        rsi.new_start_time,
        rsi.new_end_time,
        rsi.venue_changed,
        ov.name AS old_venue_name,
        ov.address_line AS old_venue_address,
        ov.district AS old_venue_district,
        ov.city AS old_venue_city,
        nv.name AS new_venue_name,
        nv.address_line AS new_venue_address,
        nv.district AS new_venue_district,
        nv.city AS new_venue_city,
        t.ticket_code,
        t.status AS ticket_status,
        t.payable_price,
        t.original_price,
        t.discount_allocated,
        t.session_seat_id,
        CONCAT_WS('', s.row_label, s.seat_number) AS seat_label,
        tt.name AS ticket_type_name,
        tt.price AS ticket_type_price,
        oi.unit_price,
        oi.final_price,
        o.order_code,
        o.status AS order_status,
        o.subtotal AS order_subtotal,
        o.discount_amount AS order_discount_amount,
        o.total_amount AS order_total_amount,
        rf.id AS refund_id,
        rf.status AS refund_status,
        rf.refund_amount,
        rf.refund_code
      FROM event_reschedule_ticket_responses rtr
      JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
      JOIN event_reschedule_session_items rsi ON rsi.id = rtr.reschedule_session_item_id
      JOIN events e ON e.id = rtr.event_id
      JOIN tickets t ON t.id = rtr.ticket_id
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = rtr.order_id
      LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN session_seats ss ON ss.id = COALESCE(t.session_seat_id, oi.session_seat_id)
      LEFT JOIN seats s ON s.id = ss.seat_id
      LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
      LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
      LEFT JOIN refund_requests rf ON rf.id = rtr.refund_request_id
      WHERE ${where.join(' AND ')}
      ORDER BY
        CASE WHEN rtr.response_status = 'PENDING' THEN 0 ELSE 1 END,
        rtr.created_at DESC
      `,
      params,
    );
    return rows;
  }

  async findCustomerResponseByIdForUpdate(responseId, client) {
    const { rows } = await client.query(
      `
      SELECT
        rtr.*,
        rr.status AS request_status,
        rr.reason_code,
        rr.reason_note,
        rr.organizer_id AS reschedule_organizer_id,
        e.title AS event_title,
        e.organizer_id AS event_organizer_id,
        org.user_id AS organizer_user_id,
        rsi.session_name,
        rsi.new_start_time,
        rsi.new_end_time,
        rsi.new_venue_id,
        rsi.new_seat_map_id,
        rsi.venue_changed,
        nv.name AS new_venue_name,
        nv.address_line AS new_venue_address,
        nv.district AS new_venue_district,
        nv.city AS new_venue_city,
        t.ticket_code,
        t.status AS ticket_status,
        t.order_item_id,
        t.session_seat_id AS ticket_session_seat_id,
        t.payable_price,
        t.original_price,
        t.discount_allocated,
        t.ticket_source,
        oi.unit_price,
        oi.final_price,
        o.user_id AS order_user_id,
        o.order_code,
        o.status AS order_status,
        o.subtotal AS order_subtotal,
        o.discount_amount AS order_discount_amount,
        o.total_amount AS order_total_amount,
        o.refunded_amount AS order_refunded_amount,
        o.buyer_email,
        o.buyer_name
      FROM event_reschedule_ticket_responses rtr
      JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
      JOIN event_reschedule_session_items rsi ON rsi.id = rtr.reschedule_session_item_id
      JOIN events e ON e.id = rtr.event_id
      JOIN organizers org ON org.id = e.organizer_id
      JOIN tickets t ON t.id = rtr.ticket_id
      JOIN order_items oi ON oi.id = t.order_item_id
      JOIN orders o ON o.id = rtr.order_id
      LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
      WHERE rtr.id = $1
      FOR UPDATE OF rtr
      `,
      [responseId],
    );
    return rows[0] || null;
  }

  async findSessionRescheduleHistory(sessionId, client = db) {
    const { rows } = await client.query(
      `
      SELECT
        rsi.*,
        rr.scope,
        rr.status AS request_status,
        rr.reason_code,
        rr.reason_note,
        rr.reviewed_at,
        rr.created_at AS requested_at,
        ov.name AS old_venue_name,
        nv.name AS new_venue_name
      FROM event_reschedule_session_items rsi
      JOIN event_reschedule_requests rr ON rr.id = rsi.reschedule_request_id
      LEFT JOIN venues ov ON ov.id = rsi.old_venue_id
      LEFT JOIN venues nv ON nv.id = rsi.new_venue_id
      WHERE rsi.event_session_id = $1
      ORDER BY rsi.created_at DESC
      `,
      [sessionId],
    );
    return rows;
  }
}

module.exports = new ReschedulingRepository();
