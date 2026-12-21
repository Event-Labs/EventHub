const db = require('../../infrastructure/database/db.client');

function slugify(title) {
  const base = String(title || 'event')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
  return `${base || 'event'}-${Date.now().toString(36)}`;
}

const ORGANIZER_REQUEST_SELECT = `
  r.id,
  r.user_id,
  r.request_type,
  r.organization_name,
  r.organization_description,
  r.business_email,
  r.business_email_verified,
  r.business_email_verified_at,
  r.business_phone,
  r.organization_avatar_url,
  r.tax_code,
  r.legal_document_url,
  r.business_license_url,
  r.legal_representative_name,
  r.legal_representative_position,
  r.legal_representative_id_url,
  r.authorization_letter_url,
  r.individual_full_name,
  r.individual_identity_number,
  r.individual_id_front_url,
  r.individual_id_back_url,
  r.individual_selfie_url,
  r.individual_tax_code,
  r.terms_accepted,
  r.terms_accepted_at,
  r.request_action,
  r.change_summary,
  r.status,
  r.review_note,
  r.reviewed_by,
  r.created_at,
  r.reviewed_at,
  r.updated_at
`;

class OrganizerEventsRepository {
  async ensureRequireAttendeeInfoColumn(client = db) {
    if (this._requireAttendeeInfoChecked) return;
    await client.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS require_attendee_info BOOLEAN NOT NULL DEFAULT FALSE');
    this._requireAttendeeInfoChecked = true;
  }

  async ensureAiImageReviewColumns(client = db) {
    if (this._aiImageReviewColumnsChecked) return;
    await client.query(`
      ALTER TABLE events
        ADD COLUMN IF NOT EXISTS review_status VARCHAR(50) DEFAULT 'PENDING',
        ADD COLUMN IF NOT EXISTS ai_flagged_reasons JSONB DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS ai_extracted_text TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS ai_image_review_results JSONB DEFAULT '{}'::jsonb
    `);
    this._aiImageReviewColumnsChecked = true;
  }

  async findOrganizerByUserId(userId) {
    const { rows } = await db.query(
      `
      SELECT *
      FROM organizers
      WHERE user_id = $1
        AND status = 'ACTIVE'
      LIMIT 1
      `,
      [userId],
    );
    return rows[0];
  }

  async findProfileRequests(userId, organizer) {
    const { rows } = await db.query(
      `
      SELECT ${ORGANIZER_REQUEST_SELECT}
      FROM organizer_requests r
      WHERE r.user_id = $1
        OR (
          $2::text IS NOT NULL
          AND r.request_type = 'ORGANIZATION'
          AND lower(r.business_email) = lower($2::text)
        )
      ORDER BY r.created_at ASC
      `,
      [userId, organizer?.business_email || null],
    );
    return rows;
  }

  async updateOrganizerProfileByUserId(userId, updates) {
    const allowedFields = ['description', 'website_url', 'social_url'];
    const { rows: columnRows } = await db.query(
      `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'organizers'
        AND column_name = ANY($1::text[])
      `,
      [allowedFields],
    );
    const existingColumns = new Set(columnRows.map((row) => row.column_name));
    const setClauses = [];
    const values = [userId];

    allowedFields.forEach((field) => {
      if (existingColumns.has(field) && updates[field] !== undefined) {
        values.push(updates[field]);
        setClauses.push(`${field} = $${values.length}`);
      }
    });

    if (!setClauses.length) {
      return this.findOrganizerByUserId(userId);
    }

    setClauses.push('updated_at = NOW()');

    const { rows } = await db.query(
      `
      UPDATE organizers
      SET ${setClauses.join(', ')}
      WHERE user_id = $1
        AND status = 'ACTIVE'
      RETURNING *
      `,
      values,
    );
    return rows[0];
  }

  async findVenueById(venueId, organizerId) {
    const { rows } = await db.query(
      `
      SELECT id, name, organizer_id
      FROM venues
      WHERE id = $1
        AND deleted_at IS NULL
        AND (organizer_id = $2 OR organizer_id IS NULL)
      LIMIT 1
      `,
      [venueId, organizerId],
    );
    return rows[0];
  }

  async findVenuesByOrganizer(organizerId) {
    const { rows } = await db.query(
      `
      SELECT
        v.id,
        v.name,
        v.country,
        v.city,
        v.district,
        v.ward,
        v.address_line,
        v.latitude,
        v.longitude,
        v.description,
        COALESCE((
          SELECT MAX(sm_cap.c)::int
          FROM seat_maps sm
          LEFT JOIN LATERAL (
            SELECT (
              (SELECT COUNT(*)::int FROM seats WHERE seat_map_id = sm.id AND COALESCE(is_disabled, false) = false)
              +
              COALESCE((
                SELECT SUM(COALESCE(NULLIF(sa->>'capacity', '')::int, 0))::int
                FROM jsonb_array_elements(
                  CASE 
                    WHEN sm.config IS NOT NULL AND (sm.config::jsonb) ? 'standingAreas' AND jsonb_typeof((sm.config::jsonb)->'standingAreas') = 'array' THEN (sm.config::jsonb)->'standingAreas'
                    WHEN sm.config IS NOT NULL AND (sm.config::jsonb) ? 'standing_areas' AND jsonb_typeof((sm.config::jsonb)->'standing_areas') = 'array' THEN (sm.config::jsonb)->'standing_areas'
                    ELSE '[]'::jsonb
                  END
                ) AS sa
              ), 0)
            ) AS c
          ) sm_cap ON true
          WHERE sm.venue_id = v.id AND sm.deleted_at IS NULL
        ), 0) AS max_seats,
        COALESCE((
          SELECT MAX(sm_cap.c)::int
          FROM seat_maps sm
          LEFT JOIN LATERAL (
            SELECT (
              (SELECT COUNT(*)::int FROM seats WHERE seat_map_id = sm.id AND COALESCE(is_disabled, false) = false)
              +
              COALESCE((
                SELECT SUM(COALESCE(NULLIF(sa->>'capacity', '')::int, 0))::int
                FROM jsonb_array_elements(
                  CASE 
                    WHEN sm.config IS NOT NULL AND (sm.config::jsonb) ? 'standingAreas' AND jsonb_typeof((sm.config::jsonb)->'standingAreas') = 'array' THEN (sm.config::jsonb)->'standingAreas'
                    WHEN sm.config IS NOT NULL AND (sm.config::jsonb) ? 'standing_areas' AND jsonb_typeof((sm.config::jsonb)->'standing_areas') = 'array' THEN (sm.config::jsonb)->'standing_areas'
                    ELSE '[]'::jsonb
                  END
                ) AS sa
              ), 0)
            ) AS c
          ) sm_cap ON true
          WHERE sm.venue_id = v.id AND sm.deleted_at IS NULL
        ), 0) AS seat_count
      FROM venues v
      WHERE (v.organizer_id = $1 OR v.organizer_id IS NULL)
        AND v.deleted_at IS NULL
      ORDER BY v.name ASC
      `,
      [organizerId],
    );
    return rows;
  }

  async findEventsByOrganizer(organizerId) {
    const { rows } = await db.query(
      `
      SELECT
        e.id,
        e.title,
        e.slug,
        e.short_description,
        e.thumbnail_url,
        e.banner_url,
        e.format,
        e.tags,
        e.visibility,
        CASE
          WHEN e.status = 'PUBLISHED' AND (e.end_time < now() OR (e.end_time IS NULL AND e.start_time < now() - interval '4 hours')) THEN 'COMPLETED'::event_status_enum
          ELSE e.status
        END AS status,
        e.approval_status,
        e.display_state,
        CASE
          WHEN (e.end_time < now() OR (e.end_time IS NULL AND e.start_time < now() - interval '4 hours')) THEN 'ENDED'
          ELSE e.sales_status
        END AS sales_status,
        e.sales_blocks,
        e.pending_revision,
        e.cancel_request,
        (
          SELECT json_build_object(
            'id', rr.id,
            'scope', rr.scope,
            'status', rr.status,
            'affected_sessions_count', rr.affected_sessions_count,
            'affected_tickets_count', rr.affected_tickets_count,
            'response_deadline', rr.response_deadline,
            'created_at', rr.created_at
          )
          FROM event_reschedule_requests rr
          WHERE rr.event_id = e.id
            AND rr.status IN ('PENDING_REVIEW', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) AS active_reschedule_request,
        e.refund_obligation_status,
        e.version,
        e.start_time,
        e.end_time,
        e.category_id,
        c.name AS category_name,
        venue_summary.venue_name,
        venue_summary.city,
        venue_summary.district,
        venue_summary.address_line,
        e.created_at,
        e.updated_at,
        (
          SELECT COUNT(DISTINCT oi.order_id)::int
          FROM order_items oi
          JOIN ticket_types tt ON tt.id = oi.ticket_type_id
          JOIN event_sessions es ON es.id = tt.event_session_id
          JOIN orders o ON o.id = oi.order_id
          WHERE es.event_id = e.id AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED', 'REFUNDED')
        ) AS paid_orders_count
      FROM events e
      LEFT JOIN event_categories c ON c.id = e.category_id
      LEFT JOIN LATERAL (
        SELECT v.name AS venue_name, v.city, v.district, v.address_line
        FROM event_sessions es
        JOIN venues v ON v.id = es.venue_id
        WHERE es.event_id = e.id AND v.deleted_at IS NULL
        ORDER BY es.start_time ASC
        LIMIT 1
      ) venue_summary ON true
      WHERE e.organizer_id = $1 AND e.deleted_at IS NULL
      ORDER BY e.updated_at DESC
      `,
      [organizerId],
    );
    return rows;
  }

  async findEventById(eventId, organizerId) {
    const { rows } = await db.query(
      `
      SELECT
        e.*,
        CASE
          WHEN e.status = 'PUBLISHED' AND (e.end_time < now() OR (e.end_time IS NULL AND e.start_time < now() - interval '4 hours')) THEN 'COMPLETED'::event_status_enum
          ELSE e.status
        END AS status,
        CASE
          WHEN (e.end_time < now() OR (e.end_time IS NULL AND e.start_time < now() - interval '4 hours')) THEN 'ENDED'
          ELSE e.sales_status
        END AS sales_status,
        c.name AS category_name,
        c.slug AS category_slug,
        venue_summary.venue_name,
        venue_summary.address AS address,
        venue_summary.city,
        venue_summary.district,
        venue_summary.venue,
        COALESCE(sessions.sessions, '[]'::json) AS sessions,
        COALESCE(ticket_types.ticket_types, '[]'::json) AS ticket_types
      FROM events e
      LEFT JOIN event_categories c ON c.id = e.category_id
      LEFT JOIN LATERAL (
        SELECT
          v.name AS venue_name,
          v.address_line AS address,
          v.city,
          v.district,
          json_build_object(
            'id', v.id,
            'name', v.name,
            'city', v.city,
            'district', v.district,
            'address_line', v.address_line
          ) AS venue
        FROM event_sessions es
        JOIN venues v ON v.id = es.venue_id
        WHERE es.event_id = e.id AND v.deleted_at IS NULL
        ORDER BY es.start_time ASC
        LIMIT 1
      ) venue_summary ON true
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object(
          'id', es.id,
          'session_name', es.session_name,
          'name', es.session_name,
          'start_time', es.start_time,
          'end_time', es.end_time,
          'venue_id', es.venue_id,
          'seat_map_id', es.seat_map_id,
          'checkin_start_time', es.checkin_start_time,
          'direct_sale_start_time', es.direct_sale_start_time,
          'direct_sale_end_time', es.direct_sale_end_time,
          'status', es.status,
          'disabled_seat_ids', COALESCE((
            SELECT json_agg(ss.seat_id)
            FROM session_seats ss
            WHERE ss.event_session_id = es.id AND ss.status = 'BLOCKED'
          ), '[]'::json),
          'ticket_types', COALESCE((
            SELECT json_agg(json_build_object(
              'id', tt_s.id,
              'event_session_id', tt_s.event_session_id,
              'name', tt_s.name,
              'description', tt_s.description,
              'price', tt_s.price,
              'quantity', tt_s.quantity,
              'max_per_order', tt_s.max_per_order,
              'sale_start', tt_s.sale_start,
              'sale_end', tt_s.sale_end,
              'is_seated', tt_s.is_seated,
              'zone_id', (
                SELECT s_sub.zone_id
                FROM ticket_type_seats tts_sub
                JOIN seats s_sub ON s_sub.id = tts_sub.seat_id
                WHERE tts_sub.ticket_type_id = tt_s.id
                LIMIT 1
              )
            ) ORDER BY tt_s.price ASC)
            FROM ticket_types tt_s
            WHERE tt_s.event_session_id = es.id
          ), '[]'::json),
          'venue', json_build_object(
            'id', v.id,
            'name', v.name,
            'city', v.city,
            'district', v.district,
            'address_line', v.address_line
          )
        ) ORDER BY es.start_time ASC) AS sessions
        FROM event_sessions es
        LEFT JOIN venues v ON v.id = es.venue_id
        WHERE es.event_id = e.id
      ) sessions ON true
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object(
          'id', tt.id,
          'event_session_id', tt.event_session_id,
          'name', tt.name,
          'description', tt.description,
          'price', tt.price,
          'quantity', tt.quantity,
          'max_per_order', tt.max_per_order,
          'sale_start', tt.sale_start,
          'sale_end', tt.sale_end,
          'is_seated', tt.is_seated,
          'zone_id', (
            SELECT s.zone_id
            FROM ticket_type_seats tts
            JOIN seats s ON s.id = tts.seat_id
            WHERE tts.ticket_type_id = tt.id
            LIMIT 1
          )
        ) ORDER BY tt.price ASC) AS ticket_types
        FROM event_sessions es_tt
        JOIN ticket_types tt ON tt.event_session_id = es_tt.id
        WHERE es_tt.event_id = e.id
      ) ticket_types ON true
      WHERE e.id = $1 AND e.organizer_id = $2 AND e.deleted_at IS NULL
      LIMIT 1
      `,
      [eventId, organizerId],
    );
    return rows[0];
  }

  async createEvent(organizerId, data) {
    await this.ensureRequireAttendeeInfoColumn();
    await this.ensureAiImageReviewColumns();
    const now = new Date();
    const startTime = data.start_time || new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const endTime = data.end_time || new Date(startTime.getTime() + 3 * 60 * 60 * 1000);
    const slug = data.slug || slugify(data.title);
    const categoryId = data.category_id || null;

    const { rows } = await db.query(
      `
      INSERT INTO events (
        organizer_id,
        category_id,
        title,
        slug,
        short_description,
        description,
        banner_url,
        thumbnail_url,
        start_time,
        end_time,
        status,
        visibility,
        format,
        tags,
        seating_rules,
        refund_policy,
        additional_terms,
        require_attendee_info
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'DRAFT', $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
      `,
      [
        organizerId,
        categoryId,
        data.title,
        slug,
        data.short_description || null,
        data.description || null,
        data.banner_url || null,
        data.thumbnail_url || null,
        startTime,
        endTime,
        data.visibility || 'PUBLIC',
        data.format || 'OFFLINE',
        data.tags || [],
        data.seating_rules || {},
        data.refund_policy || {},
        data.additional_terms || null,
        Boolean(data.require_attendee_info),
      ],
    );
    return rows[0];
  }

  async updateEvent(eventId, organizerId, data) {
    await this.ensureRequireAttendeeInfoColumn();
    await this.ensureAiImageReviewColumns();
    const fields = [];
    const values = [];
    let idx = 1;

    const allowed = [
      'category_id',
      'title',
      'short_description',
      'description',
      'banner_url',
      'thumbnail_url',
      'start_time',
      'end_time',
      'visibility',
      'format',
      'tags',
      'seating_rules',
      'refund_policy',
      'additional_terms',
      'require_attendee_info',
    ];

    allowed.forEach((key) => {
      if (data[key] !== undefined) {
        fields.push(`${key} = $${idx}`);
        if (key === 'category_id') {
          values.push(data[key] || null);
        } else {
          values.push(data[key]);
        }
        idx += 1;
      }
    });

    if (!fields.length) {
      return this.findEventById(eventId, organizerId);
    }

    values.push(eventId, organizerId);
    const { rows } = await db.query(
      `
      UPDATE events
      SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${idx} AND organizer_id = $${idx + 1} AND deleted_at IS NULL
      RETURNING *
      `,
      values,
    );
    return rows[0];
  }

  async submitEvent(eventId, organizerId, client = db) {
    const { rows } = await client.query(
      `
      UPDATE events
      SET status = 'PENDING_REVIEW', updated_at = NOW()
      WHERE id = $1 AND organizer_id = $2 AND deleted_at IS NULL
        AND status IN ('DRAFT', 'HIDDEN')
      RETURNING *
      `,
      [eventId, organizerId],
    );
    return rows[0];
  }

  async publishEvent(eventId, organizerId, client = db) {
    // Chỉ cho phép publish khi đã được Admin duyệt (status = COMPLETED, approval_status = APPROVED)
    const { rows } = await client.query(
      `
      UPDATE events
      SET status         = 'PUBLISHED',
          start_publish_at = COALESCE(start_publish_at, NOW()),
          updated_at     = NOW()
      WHERE id = $1
        AND organizer_id = $2
        AND deleted_at IS NULL
        AND status = 'COMPLETED'
        AND approval_status = 'APPROVED'
      RETURNING *
      `,
      [eventId, organizerId],
    );
    return rows[0];
  }

  /**
   * Đếm số đơn hàng đã thanh toán (PAID) của event.
   * Dùng để kiểm tra trước khi cho phép hủy.
   */
  async countPaidOrders(eventId) {
    const { rows } = await db.query(
      `
      SELECT COUNT(DISTINCT o.id)::int AS total
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      JOIN ticket_types tt ON tt.id = oi.ticket_type_id
      JOIN event_sessions es ON es.id = tt.event_session_id
      WHERE es.event_id = $1
        AND o.status = 'PAID'
      `,
      [eventId],
    );
    return rows[0]?.total ?? 0;
  }

  async findEventEditContext(eventId) {
    const { rows } = await db.query(
      `
      SELECT e.id, e.status, e.start_time,
        COALESCE((
          SELECT SUM(
            CASE
              WHEN o.status NOT IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') THEN 0
              WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
              WHEN o.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
              ELSE 0
            END
          )
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN ticket_types tt ON tt.id = oi.ticket_type_id
          JOIN event_sessions es ON es.id = tt.event_session_id
          LEFT JOIN LATERAL (
            SELECT
              COUNT(*)::int AS total_tickets,
              COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
            FROM tickets t
            WHERE t.order_item_id = oi.id
          ) tk_agg ON true
          WHERE es.event_id = e.id AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        ), 0)::int AS paid_tickets,
        COALESCE((
          SELECT json_object_agg(sales.ticket_type_id, sales.paid_quantity)
          FROM (
            SELECT tt.id AS ticket_type_id,
              COALESCE(SUM(
                CASE
                  WHEN o.status NOT IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') THEN 0
                  WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
                  WHEN o.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
                  ELSE 0
                END
              ), 0)::int AS paid_quantity
            FROM event_sessions es
            JOIN ticket_types tt ON tt.event_session_id = es.id
            LEFT JOIN order_items oi ON oi.ticket_type_id = tt.id
            LEFT JOIN orders o ON o.id = oi.order_id
            LEFT JOIN LATERAL (
              SELECT
                COUNT(*)::int AS total_tickets,
                COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
              FROM tickets t
              WHERE t.order_item_id = oi.id
            ) tk_agg ON true
            WHERE es.event_id = e.id
            GROUP BY tt.id
          ) sales
        ), '{}'::json) AS paid_by_ticket_type
      FROM events e
      WHERE e.id = $1 AND e.deleted_at IS NULL
      `,
      [eventId],
    );
    const context = rows[0];
    if (!context) return null;
    context.paid_tickets = Number(context.paid_tickets || 0);
    context.paid_by_ticket_type = context.paid_by_ticket_type || {};
    return context;
  }

  /**
   * Hủy event — chỉ cho phép khi status = PUBLISHED hoặc COMPLETED (đã duyệt nhưng chưa public).
   * Không được hủy nếu đã có đơn PAID.
   */
  async cancelEvent(eventId, organizerId) {
    const { rows } = await db.query(
      `
      UPDATE events
      SET status     = 'CANCELLED',
          updated_at = NOW()
      WHERE id = $1
        AND organizer_id = $2
        AND deleted_at IS NULL
        AND status IN ('PUBLISHED', 'COMPLETED')
      RETURNING id, title, status, approval_status, organizer_id
      `,
      [eventId, organizerId],
    );
    return rows[0] ?? null;
  }

  /**
   * Xóa bản nháp sự kiện — chỉ cho phép xóa khi status = DRAFT
   */
  async deleteDraftEvent(eventId, organizerId) {
    const { rows } = await db.query(
      `
      UPDATE events
      SET deleted_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
        AND organizer_id = $2
        AND status = 'DRAFT'
        AND deleted_at IS NULL
      RETURNING id, title, status
      `,
      [eventId, organizerId],
    );
    return rows[0] ?? null;
  }

  async createSession(eventId, data) {
    const { rows } = await db.query(
      `
      INSERT INTO event_sessions (
        event_id,
        venue_id,
        seat_map_id,
        session_name,
        start_time,
        end_time,
        checkin_start_time,
        direct_sale_start_time,
        direct_sale_end_time
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
      `,
      [
        eventId,
        data.venue_id,
        data.seat_map_id || null,
        data.session_name || null,
        data.start_time,
        data.end_time,
        data.checkin_start_time || null,
        data.direct_sale_start_time || null,
        data.direct_sale_end_time || null,
      ],
    );
    return rows[0];
  }

  async updateSession(sessionId, eventId, data) {
    const fields = [];
    const values = [];
    let idx = 1;

    [
      'venue_id',
      'seat_map_id',
      'session_name',
      'start_time',
      'end_time',
      'checkin_start_time',
      'direct_sale_start_time',
      'direct_sale_end_time',
    ].forEach((key) => {
      if (data[key] !== undefined) {
        fields.push(`${key} = $${idx}`);
        values.push(data[key]);
        idx += 1;
      }
    });

    if (!fields.length) return null;

    values.push(sessionId, eventId);
    const { rows } = await db.query(
      `
      UPDATE event_sessions
      SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${idx} AND event_id = $${idx + 1}
      RETURNING *
      `,
      values,
    );
    return rows[0];
  }

  async deleteSession(sessionId, eventId) {
    const { rowCount } = await db.query(
      'DELETE FROM event_sessions WHERE id = $1 AND event_id = $2',
      [sessionId, eventId],
    );
    return rowCount > 0;
  }

  async findSession(eventId, sessionId) {
    const { rows } = await db.query(
      'SELECT * FROM event_sessions WHERE id = $1 AND event_id = $2',
      [sessionId, eventId],
    );
    return rows[0];
  }

  async syncEventTimesFromSessions(eventId) {
    await db.query(
      `
      UPDATE events e
      SET
        start_time = sub.min_start,
        end_time = sub.max_end,
        updated_at = NOW()
      FROM (
        SELECT MIN(start_time) AS min_start, MAX(end_time) AS max_end
        FROM event_sessions
        WHERE event_id = $1
      ) sub
      WHERE e.id = $1 AND sub.min_start IS NOT NULL
      `,
      [eventId],
    );
  }

  async createTicketType(sessionId, data) {
    const { rows } = await db.query(
      `
      INSERT INTO ticket_types (
        event_session_id,
        name,
        description,
        price,
        quantity,
        max_per_order,
        sale_start,
        sale_end,
        is_seated
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
      `,
      [
        sessionId,
        data.name,
        data.description || null,
        data.price,
        data.quantity,
        data.max_per_order || 10,
        data.sale_start || null,
        data.sale_end || null,
        data.is_seated !== undefined ? data.is_seated : true,
      ],
    );
    return rows[0];
  }

  async updateTicketType(ticketTypeId, sessionId, data) {
    const fields = [];
    const values = [];
    let idx = 1;

    ['name', 'description', 'price', 'quantity', 'max_per_order', 'sale_start', 'sale_end', 'is_seated'].forEach((key) => {
      if (data[key] !== undefined) {
        fields.push(`${key} = $${idx}`);
        values.push(data[key]);
        idx += 1;
      }
    });

    if (!fields.length) return null;

    values.push(ticketTypeId, sessionId);
    const { rows } = await db.query(
      `
      UPDATE ticket_types
      SET ${fields.join(', ')}
      WHERE id = $${idx} AND event_session_id = $${idx + 1}
      RETURNING *
      `,
      values,
    );
    return rows[0];
  }

  async deleteTicketType(ticketTypeId, sessionId) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      const { rows: blockingCheck } = await client.query(
        `
        SELECT 1 FROM order_items oi WHERE oi.ticket_type_id = $1
        UNION ALL
        SELECT 1 FROM tickets t WHERE t.ticket_type_id = $1
        UNION ALL
        SELECT 1 FROM ticket_holds th WHERE th.ticket_type_id = $1 AND th.status = 'ACTIVE' AND th.expires_at > NOW()
        LIMIT 1
        `,
        [ticketTypeId],
      );
      if (blockingCheck.length > 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        `DELETE FROM ticket_holds WHERE ticket_type_id = $1 AND (status != 'ACTIVE' OR expires_at <= NOW())`,
        [ticketTypeId],
      );
      const { rowCount } = await client.query(
        'DELETE FROM ticket_types WHERE id = $1 AND event_session_id = $2',
        [ticketTypeId, sessionId],
      );
      await client.query('COMMIT');
      return rowCount > 0;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async findTicketType(sessionId, ticketTypeId) {
    const { rows } = await db.query(
      'SELECT * FROM ticket_types WHERE id = $1 AND event_session_id = $2',
      [ticketTypeId, sessionId],
    );
    return rows[0];
  }

  async assignZonesToTicketTypes(sessionId, assignments, disabledSeatIds = null) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      await client.query(
        `
        DELETE FROM ticket_type_seats
        WHERE ticket_type_id IN (
          SELECT id FROM ticket_types WHERE event_session_id = $1
        )
        `,
        [sessionId],
      );

      await client.query(
        `
        DELETE FROM session_seats ss
        WHERE ss.event_session_id = $1
          AND ss.seat_id NOT IN (
            SELECT s.id
            FROM event_sessions es
            JOIN seats s ON s.seat_map_id = es.seat_map_id
            WHERE es.id = $1
          )
        `,
        [sessionId],
      );

      await client.query(
        `
        INSERT INTO session_seats (event_session_id, seat_id, status)
        SELECT $1, s.id, 'AVAILABLE'
        FROM event_sessions es
        JOIN seats s ON s.seat_map_id = es.seat_map_id
        WHERE es.id = $1
          AND COALESCE(s.is_disabled, false) = false
          AND NOT EXISTS (
            SELECT 1 FROM session_seats ss
            WHERE ss.event_session_id = $1 AND ss.seat_id = s.id
          )
        `,
        [sessionId],
      );

      if (assignments.length > 0) {
        const ticketTypeIds = assignments.map((a) => a.ticket_type_id);
        const zoneIds = assignments.map((a) => a.zone_id);
        await client.query(
          `
          INSERT INTO ticket_type_seats (ticket_type_id, seat_id)
          SELECT a.ticket_type_id, s.id
          FROM UNNEST($1::uuid[], $2::uuid[]) AS a(ticket_type_id, zone_id)
          JOIN seats s ON s.zone_id = a.zone_id
          WHERE s.seat_map_id = (
            SELECT seat_map_id FROM event_sessions WHERE id = $3
          )
            AND COALESCE(s.is_disabled, false) = false
            AND NOT EXISTS (
              SELECT 1 FROM ticket_type_seats tts
              WHERE tts.ticket_type_id = a.ticket_type_id AND tts.seat_id = s.id
            )
          `,
          [ticketTypeIds, zoneIds, sessionId],
        );
      }

      if (Array.isArray(disabledSeatIds)) {
        if (disabledSeatIds.length > 0) {
          await client.query(
            `
            UPDATE session_seats
            SET status = 'BLOCKED'
            WHERE event_session_id = $1
              AND seat_id = ANY($2::uuid[])
              AND (status = 'AVAILABLE' OR status IS NULL)
            `,
            [sessionId, disabledSeatIds],
          );
          await client.query(
            `
            UPDATE session_seats
            SET status = 'AVAILABLE'
            WHERE event_session_id = $1
              AND status = 'BLOCKED'
              AND NOT (seat_id = ANY($2::uuid[]))
            `,
            [sessionId, disabledSeatIds],
          );
        } else {
          await client.query(
            `
            UPDATE session_seats
            SET status = 'AVAILABLE'
            WHERE event_session_id = $1
              AND status = 'BLOCKED'
            `,
            [sessionId],
          );
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getTicketTypeCommitmentStats(eventId) {
    const { rows } = await db.query(
      `
      SELECT
        tt.id AS ticket_type_id,
        tt.name,
        tt.quantity AS current_quota,
        COALESCE(SUM(CASE WHEN t.status IN ('VALID', 'USED', 'REFUND_REQUESTED') THEN 1 ELSE 0 END), 0)::int AS issued_tickets_count,
        COALESCE((
          SELECT SUM(th.quantity)::int
          FROM ticket_holds th
          WHERE th.ticket_type_id = tt.id AND th.status = 'ACTIVE' AND th.expires_at > now()
        ), 0)::int AS active_holds_count
      FROM event_sessions es
      JOIN ticket_types tt ON tt.event_session_id = es.id
      LEFT JOIN tickets t ON t.ticket_type_id = tt.id
      WHERE es.event_id = $1
      GROUP BY tt.id, tt.name, tt.quantity
      `,
      [eventId],
    );
    return rows;
  }

  async getEventFinancialSummary(eventId) {
    const { rows } = await db.query(
      `
      SELECT
        (
          SELECT COALESCE(COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'PAID'), 0)::int
          FROM orders o
          WHERE o.id IN (
            SELECT oi.order_id
            FROM order_items oi
            JOIN ticket_types tt ON tt.id = oi.ticket_type_id
            JOIN event_sessions es ON es.id = tt.event_session_id
            WHERE es.event_id = e.id
          )
        ) AS paid_orders_count,
        (
          SELECT COALESCE(COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'PENDING' AND o.expired_at > now()), 0)::int
          FROM orders o
          WHERE o.id IN (
            SELECT oi.order_id
            FROM order_items oi
            JOIN ticket_types tt ON tt.id = oi.ticket_type_id
            JOIN event_sessions es ON es.id = tt.event_session_id
            WHERE es.event_id = e.id
          )
        ) AS pending_orders_count,
        (
          SELECT COALESCE(SUM(o.total_amount) FILTER (WHERE o.status = 'PAID'), 0)::numeric
          FROM orders o
          WHERE o.id IN (
            SELECT oi.order_id
            FROM order_items oi
            JOIN ticket_types tt ON tt.id = oi.ticket_type_id
            JOIN event_sessions es ON es.id = tt.event_session_id
            WHERE es.event_id = e.id
          )
        ) AS total_paid_amount,
        (
          SELECT COALESCE(COUNT(DISTINCT t.id) FILTER (WHERE t.status IN ('VALID', 'USED', 'REFUND_REQUESTED')), 0)::int
          FROM tickets t
          JOIN ticket_types tt ON tt.id = t.ticket_type_id
          JOIN event_sessions es ON es.id = tt.event_session_id
          WHERE es.event_id = e.id
        ) AS issued_tickets_count,
        (
          SELECT COALESCE(COUNT(DISTINCT th.id), 0)::int
          FROM ticket_holds th
          JOIN ticket_types tt ON tt.id = th.ticket_type_id
          JOIN event_sessions es ON es.id = tt.event_session_id
          WHERE es.event_id = e.id AND th.status = 'ACTIVE' AND th.expires_at > now()
        ) AS active_holds_count
      FROM events e
      WHERE e.id = $1
      `,
      [eventId],
    );
    return rows[0] || {
      paid_orders_count: 0,
      pending_orders_count: 0,
      total_paid_amount: 0,
      issued_tickets_count: 0,
      active_holds_count: 0,
    };
  }

  async getUnreconciledTransactionsCount(eventId) {
    const { rows } = await db.query(
      `
      SELECT COUNT(*)::int AS count
      FROM payment_orders po
      JOIN orders o ON o.id = po.order_id
      JOIN order_items oi ON oi.order_id = o.id
      JOIN ticket_types tt ON tt.id = oi.ticket_type_id
      JOIN event_sessions es ON es.id = tt.event_session_id
      WHERE es.event_id = $1
        AND po.status IN ('PENDING', 'PROCESSING', 'UNKNOWN')
        AND po.created_at > now() - interval '30 minutes'
      `,
      [eventId],
    );
    return rows[0]?.count || 0;
  }

  /**
   * SQL predicate for events in statuses that reserve venues / seat maps against overlapping sessions:
   * Đang bán vé (PUBLISHED), Tạm dừng bán (PAUSED), Đã ẩn (HIDDEN), Chờ xuất bản (APPROVED), Chờ duyệt (PENDING_REVIEW).
   */
  static BLOCKING_EVENT_STATUS_SQL = `
    e.deleted_at IS NULL
    AND e.status <> 'CANCELLED'
    AND (e.display_state IS NULL OR e.display_state <> 'SUSPENDED_BY_ADMIN')
    AND NOT (
      e.end_time < NOW()
      OR (e.end_time IS NULL AND e.start_time IS NOT NULL AND e.start_time < NOW() - INTERVAL '4 hours')
    )
    AND NOT (e.status = 'COMPLETED' AND (e.approval_status IS NULL OR e.approval_status <> 'APPROVED'))
    AND (
      e.display_state = 'HIDDEN_BY_ORGANIZER'
      OR e.status = 'HIDDEN'
      OR e.sales_status = 'PAUSED'
      OR e.approval_status = 'APPROVED'
      OR e.status = 'PUBLISHED'
      OR e.status = 'PENDING_REVIEW'
    )
  `;

  async findOccupiedSessionSlots(organizerId, excludeEventId = null) {
    const { rows } = await db.query(
      `
      SELECT
        es.id AS session_id,
        es.venue_id,
        es.seat_map_id,
        es.start_time,
        es.end_time,
        es.session_name,
        e.id AS event_id,
        e.title AS event_title,
        e.status,
        e.approval_status,
        e.display_state,
        e.sales_status
      FROM event_sessions es
      JOIN events e ON e.id = es.event_id
      WHERE e.organizer_id = $1
        AND ($2::uuid IS NULL OR e.id <> $2::uuid)
        AND ${OrganizerEventsRepository.BLOCKING_EVENT_STATUS_SQL}
      ORDER BY es.start_time ASC
      `,
      [organizerId, excludeEventId || null],
    );
    return rows;
  }

  async findSessionResourceConflict({ venueId, seatMapId = null, startTime, endTime, excludeEventId = null }) {
    const { rows } = await db.query(
      `
      SELECT
        es.id AS session_id,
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
      WHERE ($5::uuid IS NULL OR e.id <> $5::uuid)
        AND ${OrganizerEventsRepository.BLOCKING_EVENT_STATUS_SQL}
        AND (
          es.venue_id = $1::uuid
          OR ($2::uuid IS NOT NULL AND es.seat_map_id = $2::uuid)
        )
        AND es.start_time < $4::timestamptz
        AND es.end_time > $3::timestamptz
      LIMIT 1
      `,
      [venueId, seatMapId || null, startTime, endTime, excludeEventId || null],
    );
    return rows[0] || null;
  }
}

module.exports = new OrganizerEventsRepository();

