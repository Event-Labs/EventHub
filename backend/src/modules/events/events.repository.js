const db = require('../../infrastructure/database/db.client');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');

const HOLD_SECONDS = Number(process.env.TICKET_HOLD_SECONDS || 900);

const PUBLIC_EVENT_WHERE = `
  e.status IN ('PUBLISHED', 'COMPLETED')
  AND e.visibility = 'PUBLIC'
  AND e.approval_status = 'APPROVED'
  AND e.deleted_at IS NULL
  AND COALESCE(e.display_state, 'VISIBLE') = 'VISIBLE'
  AND (e.start_publish_at IS NULL OR e.start_publish_at <= now())
  AND (e.end_publish_at IS NULL OR e.end_publish_at >= now())
`;

const EVENT_CARD_SELECT = `
  e.id,
  e.title,
  e.slug,
  e.short_description,
  e.thumbnail_url,
  e.banner_url,
  e.status,
  COALESCE(e.display_state, 'VISIBLE') AS display_state,
  CASE 
    WHEN e.status IN ('COMPLETED', 'CANCELLED') THEN 'CLOSED'
    WHEN COALESCE(time_summary.end_time, e.end_time) < NOW() THEN 'ENDED'
    ELSE COALESCE(e.sales_status, 'ON_SALE')
  END AS sales_status,
  COALESCE(e.sales_blocks, '[]'::jsonb) AS sales_blocks,
  e.cancel_reason_note,
  e.cancel_reason_code,
  COALESCE(time_summary.start_time, e.start_time) AS start_time,
  COALESCE(time_summary.end_time, e.end_time) AS end_time,
  e.created_at,
  COALESCE(e.tags, ARRAY[]::text[]) AS tags,
  c.id AS category_id,
  c.name AS category_name,
  c.slug AS category_slug,
  organizer.id AS organizer_id,
  COALESCE(organizer.organization_name, organizer_user.full_name) AS organizer_name,
  COALESCE(organizer.organization_avatar_url, organizer_user.avatar_url) AS organizer_avatar_url,
  COALESCE(org_sub.priority_support, false) AS is_priority_support,
  org_sub.plan_name AS organizer_plan_name,
  venue_summary.venue_name,
  venue_summary.city,
  venue_summary.district,
  venue_summary.address_line,
  price_summary.min_price,
  price_summary.max_price,
  e.require_attendee_info,
  CASE WHEN fav_user.id IS NOT NULL AND e.id = ANY(COALESCE(fav_user.favorite_event_ids, '{}')) THEN true ELSE false END AS is_favorited
`;

const EVENT_CARD_JOINS = `
  LEFT JOIN event_categories c ON c.id = e.category_id
  LEFT JOIN organizers organizer ON organizer.id = e.organizer_id
  LEFT JOIN users organizer_user ON organizer_user.id = organizer.user_id
  LEFT JOIN LATERAL (
    SELECT
      s.name AS plan_name,
      COALESCE(s.priority_support, false) AS priority_support
    FROM organizer_subscriptions os
    JOIN subscriptions s ON os.subscription_id = s.id
    WHERE os.organizer_id = e.organizer_id
      AND os.status = 'ACTIVE'
      AND os.start_date <= now()
      AND os.end_date >= now()
      AND s.deleted_at IS NULL
    ORDER BY s.priority_support DESC, os.start_date DESC
    LIMIT 1
  ) org_sub ON true
  LEFT JOIN LATERAL (
    SELECT MIN(es_time.start_time) AS start_time, MAX(es_time.end_time) AS end_time
    FROM event_sessions es_time
    WHERE es_time.event_id = e.id
  ) time_summary ON true
  LEFT JOIN LATERAL (
    SELECT v.name AS venue_name, v.city, v.district, v.address_line
    FROM event_sessions es
    JOIN venues v ON v.id = es.venue_id
    WHERE es.event_id = e.id AND v.deleted_at IS NULL
    ORDER BY es.start_time ASC
    LIMIT 1
  ) venue_summary ON true
  LEFT JOIN LATERAL (
    SELECT MIN(tt.price) AS min_price, MAX(tt.price) AS max_price
    FROM event_sessions es
    JOIN ticket_types tt ON tt.event_session_id = es.id
    WHERE es.event_id = e.id
  ) price_summary ON true
  LEFT JOIN users fav_user ON fav_user.id = $1
`;

function buildListQuery(filters) {
  const params = [filters.userId || null];
  const where = [PUBLIC_EVENT_WHERE];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.keyword) {
    const rawKeyword = String(filters.keyword).trim();
    const cleanKeyword = rawKeyword.replace(/^#+/, '');
    const keywordParam = addParam(`%${rawKeyword}%`);
    const cleanKeywordParam = addParam(`%${cleanKeyword}%`);
    where.push(`(
      e.title ILIKE ${keywordParam}
      OR e.short_description ILIKE ${keywordParam}
      OR e.description ILIKE ${keywordParam}
      OR c.name ILIKE ${keywordParam}
      OR organizer.organization_name ILIKE ${keywordParam}
      OR organizer_user.full_name ILIKE ${keywordParam}
      OR array_to_string(e.tags, ' ') ILIKE ${keywordParam}
      OR array_to_string(e.tags, ' ') ILIKE ${cleanKeywordParam}
      OR EXISTS (
        SELECT 1 FROM event_sessions es_kw
        JOIN venues v_kw ON v_kw.id = es_kw.venue_id
        WHERE es_kw.event_id = e.id
          AND v_kw.deleted_at IS NULL
          AND (
            v_kw.city ILIKE ${keywordParam}
            OR v_kw.district ILIKE ${keywordParam}
            OR v_kw.address_line ILIKE ${keywordParam}
            OR v_kw.name ILIKE ${keywordParam}
          )
      )
    )`);
  }

  if (filters.categoryId) where.push(`e.category_id = ${addParam(filters.categoryId)}`);
  if (filters.categorySlug) where.push(`c.slug = ${addParam(filters.categorySlug)}`);
  if (filters.location) {
    const locationParam = addParam(`%${filters.location}%`);
    where.push(`EXISTS (
      SELECT 1 FROM event_sessions es_loc
      JOIN venues v_loc ON v_loc.id = es_loc.venue_id
      WHERE es_loc.event_id = e.id
        AND v_loc.deleted_at IS NULL
        AND (
          v_loc.city ILIKE ${locationParam}
          OR v_loc.district ILIKE ${locationParam}
          OR v_loc.address_line ILIKE ${locationParam}
          OR v_loc.name ILIKE ${locationParam}
        )
    )`);
  }

  if (filters.startDate) where.push(`COALESCE(time_summary.start_time, e.start_time) >= ${addParam(filters.startDate)}`);
  if (filters.endDate) where.push(`COALESCE(time_summary.start_time, e.start_time) <= ${addParam(filters.endDate)}`);
  if (filters.activeAt) {
    where.push(`e.status != 'COMPLETED'`);
    where.push(`COALESCE(e.sales_status, 'ON_SALE') != 'ENDED'`);
    where.push(`COALESCE(time_summary.end_time, e.end_time, time_summary.start_time, e.start_time) >= ${addParam(filters.activeAt)}`);
  }

  if (filters.minPrice !== undefined) {
    where.push(`EXISTS (
      SELECT 1 FROM event_sessions es_price_min
      JOIN ticket_types tt_price_min ON tt_price_min.event_session_id = es_price_min.id
      WHERE es_price_min.event_id = e.id AND tt_price_min.price >= ${addParam(filters.minPrice)}
    )`);
  }

  if (filters.maxPrice !== undefined) {
    where.push(`EXISTS (
      SELECT 1 FROM event_sessions es_price_max
      JOIN ticket_types tt_price_max ON tt_price_max.event_session_id = es_price_max.id
      WHERE es_price_max.event_id = e.id AND tt_price_max.price <= ${addParam(filters.maxPrice)}
    )`);
  }

  const sortMap = {
    start_time: `CASE WHEN e.status = 'COMPLETED' OR COALESCE(time_summary.end_time, e.end_time, time_summary.start_time, e.start_time) < NOW() THEN 1 ELSE 0 END ASC, COALESCE(time_summary.start_time, e.start_time)`,
    created_at: 'e.created_at',
    updated_at: 'e.updated_at',
    price: 'price_summary.min_price',
  };
  const sortColumn = sortMap[filters.sortBy] || sortMap.start_time;
  const sortDirection = filters.sortOrder === 'desc' ? 'DESC' : 'ASC';
  const countParams = [...params];
  const limitParam = addParam(filters.limit);
  const offsetParam = addParam(filters.offset);
  const fromClause = `FROM events e ${EVENT_CARD_JOINS} WHERE ${where.join('\nAND ')}`;

  return {
    list: `
      SELECT ${EVENT_CARD_SELECT}
      ${fromClause}
      ORDER BY
        COALESCE(org_sub.priority_support, false) DESC,
        ${sortColumn} ${sortDirection} NULLS LAST,
        e.id ASC
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `,
    count: `SELECT COUNT(DISTINCT e.id)::int AS total ${fromClause}`,
    params,
    countParams,
  };
}

class EventsRepository {
  async ensureRequireAttendeeInfoColumn(client = db) {
    if (this._requireAttendeeInfoChecked) return;
    await client.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS require_attendee_info BOOLEAN NOT NULL DEFAULT FALSE');
    this._requireAttendeeInfoChecked = true;
  }

  async findPublicCategories() {
    const query = `
      SELECT
        c.id,
        c.name,
        c.slug,
        c.description,
        COUNT(e.id)::int AS event_count
      FROM event_categories c
      LEFT JOIN events e ON e.category_id = c.id AND ${PUBLIC_EVENT_WHERE}
      WHERE COALESCE(c.is_active, true) = true
        AND c.deleted_at IS NULL
      GROUP BY c.id, c.name, c.slug, c.description
      ORDER BY event_count DESC, c.name ASC
    `;
    const { rows } = await db.query(query);
    return rows;
  }

  async findPublicOrganizers() {
    const query = `
      SELECT DISTINCT ON (o.id)
        o.id,
        COALESCE(o.organization_name, u.full_name, 'Ban tổ chức') AS name,
        COALESCE(o.organization_avatar_url, u.avatar_url) AS avatar_url,
        COUNT(e.id)::int AS event_count
      FROM organizers o
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN events e ON e.organizer_id = o.id AND e.status = 'PUBLISHED' AND e.deleted_at IS NULL
      WHERE o.status = 'ACTIVE'
      GROUP BY o.id, o.organization_name, u.full_name, o.organization_avatar_url, u.avatar_url
      ORDER BY o.id, event_count DESC
      LIMIT 15
    `;
    const { rows } = await db.query(query);
    return rows.sort((a, b) => b.event_count - a.event_count);
  }

  async findPublicEvents(filters) {
    const { list, count, params, countParams } = buildListQuery(filters);
    const [listResult, countResult] = await Promise.all([
      db.query(list, params),
      db.query(count, countParams),
    ]);
    return { rows: listResult.rows, total: countResult.rows[0]?.total || 0 };
  }

  async findPublicEventByIdentifier(identifier, userId = null, { includeDescription = true } = {}) {
    await this.ensureRequireAttendeeInfoColumn();
    const rawIdentifier = String(identifier || '').trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawIdentifier);
    const identifierClause = isUuid ? 'e.id = $2::uuid' : 'e.slug = $2';

    const targetEventSelect = includeDescription
      ? 'SELECT e.*, (e.description IS NOT NULL AND length(e.description) > 0) AS has_description'
      : `SELECT
          e.id,
          e.title,
          e.slug,
          e.short_description,
          e.thumbnail_url,
          e.banner_url,
          e.status,
          e.display_state,
          e.sales_status,
          e.sales_blocks,
          e.cancel_reason_note,
          e.cancel_reason_code,
          e.start_time,
          e.end_time,
          e.created_at,
          e.tags,
          e.category_id,
          e.organizer_id,
          e.additional_terms,
          e.seating_rules,
          e.require_attendee_info,
          e.refund_policy,
          e.waiting_room_config,
          NULL::text AS description,
          (e.description IS NOT NULL AND length(e.description) > 0) AS has_description`;

    const buildDetailQuery = (whereClause) => `
      WITH target_event AS (
        ${targetEventSelect}
        FROM events e
        WHERE e.deleted_at IS NULL
          AND e.approval_status = 'APPROVED'
          AND e.visibility = 'PUBLIC'
          AND ${whereClause}
        LIMIT 1
      ),
      event_sessions_agg AS (
        SELECT
          es.id,
          es.event_id,
          es.session_name,
          es.start_time,
          es.end_time,
          es.checkin_start_time,
          es.direct_sale_start_time,
          es.direct_sale_end_time,
          es.status,
          es.seat_map_id,
          v.id AS venue_id,
          v.name AS venue_name,
          v.country AS venue_country,
          v.city AS venue_city,
          v.district AS venue_district,
          v.ward AS venue_ward,
          v.address_line AS venue_address_line,
          v.description AS venue_description,
          v.latitude AS venue_latitude,
          v.longitude AS venue_longitude,
          sm.config AS seat_map_config
        FROM event_sessions es
        JOIN target_event te ON te.id = es.event_id
        JOIN venues v ON v.id = es.venue_id
        LEFT JOIN seat_maps sm ON sm.id = es.seat_map_id
        WHERE v.deleted_at IS NULL
      ),
      event_ticket_types AS (
        SELECT
          tt.id,
          tt.event_session_id,
          tt.name,
          tt.description,
          tt.price,
          tt.quantity,
          tt.max_per_order,
          tt.sale_start,
          tt.sale_end,
          tt.is_seated,
          esa.seat_map_config->'standingAreas' AS standing_areas
        FROM event_sessions_agg esa
        JOIN ticket_types tt ON tt.event_session_id = esa.id
      ),
      sold_by_tt AS (
        SELECT
          oi.ticket_type_id,
          COALESCE(SUM(
            CASE
              WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
              WHEN o.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
              ELSE 0
            END
          ), 0)::int AS sold_quantity
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*)::int AS total_tickets,
            COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
          FROM tickets t
          WHERE t.order_item_id = oi.id
        ) tk_agg ON true
        WHERE oi.ticket_type_id IN (SELECT id FROM event_ticket_types)
          AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        GROUP BY oi.ticket_type_id
      ),
      holds_by_tt AS (
        SELECT
          th.ticket_type_id,
          COALESCE(SUM(th.quantity), 0)::int AS active_hold_quantity
        FROM ticket_holds th
        WHERE th.ticket_type_id IN (SELECT id FROM event_ticket_types)
          AND th.status = 'ACTIVE'
          AND th.expires_at > now()
        GROUP BY th.ticket_type_id
      )
      SELECT
        e.id,
        e.title,
        e.slug,
        e.short_description,
        e.thumbnail_url,
        e.banner_url,
        e.status,
        COALESCE(e.display_state, 'VISIBLE') AS display_state,
        CASE
          WHEN e.status IN ('COMPLETED', 'CANCELLED') THEN 'CLOSED'
          WHEN COALESCE(time_summary.end_time, e.end_time) < NOW() THEN 'ENDED'
          ELSE COALESCE(e.sales_status, 'ON_SALE')
        END AS sales_status,
        COALESCE(e.sales_blocks, '[]'::jsonb) AS sales_blocks,
        e.cancel_reason_note,
        e.cancel_reason_code,
        COALESCE(time_summary.start_time, e.start_time) AS start_time,
        COALESCE(time_summary.end_time, e.end_time) AS end_time,
        e.created_at,
        COALESCE(e.tags, ARRAY[]::text[]) AS tags,
        c.id AS category_id,
        c.name AS category_name,
        c.slug AS category_slug,
        organizer.id AS organizer_id,
        COALESCE(organizer.organization_name, organizer_user.full_name) AS organizer_name,
        COALESCE(organizer.organization_avatar_url, organizer_user.avatar_url) AS organizer_avatar_url,
        COALESCE(org_sub.priority_support, false) AS is_priority_support,
        org_sub.plan_name AS organizer_plan_name,
        venue_summary.venue_name,
        venue_summary.city,
        venue_summary.district,
        venue_summary.address_line,
        price_summary.min_price,
        price_summary.max_price,
        e.description,
        e.has_description,
        e.additional_terms,
        e.seating_rules,
        e.require_attendee_info,
        e.refund_policy,
        e.waiting_room_config,
        CASE WHEN fav_user.id IS NOT NULL AND e.id = ANY(COALESCE(fav_user.favorite_event_ids, '{}')) THEN true ELSE false END AS is_favorited,
        json_build_object(
          'id', organizer.id,
          'full_name', COALESCE(organizer.organization_name, organizer_user.full_name),
          'organization_name', organizer.organization_name,
          'avatar_url', organizer_user.avatar_url
        ) AS organizer,
        COALESCE(sessions.sessions, '[]'::json) AS sessions,
        COALESCE(ticket_types.ticket_types, '[]'::json) AS ticket_types
      FROM target_event e
      LEFT JOIN event_categories c ON c.id = e.category_id
      LEFT JOIN organizers organizer ON organizer.id = e.organizer_id
      LEFT JOIN users organizer_user ON organizer_user.id = organizer.user_id
      LEFT JOIN LATERAL (
        SELECT
          s.name AS plan_name,
          COALESCE(s.priority_support, false) AS priority_support
        FROM organizer_subscriptions os
        JOIN subscriptions s ON os.subscription_id = s.id
        WHERE os.organizer_id = e.organizer_id
          AND os.status = 'ACTIVE'
          AND os.start_date <= now()
          AND os.end_date >= now()
          AND s.deleted_at IS NULL
        ORDER BY s.priority_support DESC, os.start_date DESC
        LIMIT 1
      ) org_sub ON true
      LEFT JOIN LATERAL (
        SELECT MIN(start_time) AS start_time, MAX(end_time) AS end_time
        FROM event_sessions_agg
      ) time_summary ON true
      LEFT JOIN LATERAL (
        SELECT venue_name, venue_city AS city, venue_district AS district, venue_address_line AS address_line
        FROM event_sessions_agg
        ORDER BY start_time ASC
        LIMIT 1
      ) venue_summary ON true
      LEFT JOIN LATERAL (
        SELECT MIN(price) AS min_price, MAX(price) AS max_price
        FROM event_ticket_types
      ) price_summary ON true
      LEFT JOIN users fav_user ON fav_user.id = $1
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object(
          'id', esa.id,
          'session_name', esa.session_name,
          'start_time', esa.start_time,
          'end_time', esa.end_time,
          'checkin_start_time', esa.checkin_start_time,
          'direct_sale_start_time', esa.direct_sale_start_time,
          'direct_sale_end_time', esa.direct_sale_end_time,
          'status', esa.status,
          'seat_map_id', esa.seat_map_id,
          'has_seat_map', (esa.seat_map_id IS NOT NULL),
          'venue', json_build_object(
            'id', esa.venue_id,
            'name', esa.venue_name,
            'country', esa.venue_country,
            'city', esa.venue_city,
            'district', esa.venue_district,
            'ward', esa.venue_ward,
            'address_line', esa.venue_address_line,
            'description', esa.venue_description,
            'latitude', esa.venue_latitude,
            'longitude', esa.venue_longitude
          )
        ) ORDER BY esa.start_time ASC) AS sessions
        FROM event_sessions_agg esa
      ) sessions ON true
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object(
          'id', ett.id,
          'event_session_id', ett.event_session_id,
          'name', ett.name,
          'description', ett.description,
          'price', ett.price,
          'quantity', ett.quantity,
          'sold_quantity', COALESCE(sb.sold_quantity, 0),
          'active_hold_quantity', COALESCE(hb.active_hold_quantity, 0),
          'available_quantity', GREATEST(ett.quantity - COALESCE(sb.sold_quantity, 0) - COALESCE(hb.active_hold_quantity, 0), 0),
          'max_per_order', ett.max_per_order,
          'sale_start', ett.sale_start,
          'sale_end', ett.sale_end,
          'is_seated', ett.is_seated,
          'standing_areas', ett.standing_areas
        ) ORDER BY ett.price ASC) AS ticket_types
        FROM event_ticket_types ett
        LEFT JOIN sold_by_tt sb ON sb.ticket_type_id = ett.id
        LEFT JOIN holds_by_tt hb ON hb.ticket_type_id = ett.id
      ) ticket_types ON true
    `;

    const query = buildDetailQuery(identifierClause);
    const { rows } = await db.query(query, [userId, rawIdentifier]);
    if (rows[0]) return rows[0];

    // Fallback: match by title, slug prefix, or key words
    if (rawIdentifier) {
      const cleanTitle = rawIdentifier.replace(/[-_]+/g, ' ').trim();
      const noAcc = cleanTitle
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase();
      const words = noAcc.split(/\s+/).filter((w) => w.length > 2);
      const w1 = words[0] || '';
      const w2 = words[words.length - 1] || '';

      const lookupQuery = `
        SELECT e.id
        FROM events e
        WHERE e.deleted_at IS NULL
          AND e.approval_status = 'APPROVED'
          AND e.visibility = 'PUBLIC'
          AND (
            e.slug ILIKE $1 || '%'
            OR lower(e.title) = lower($1)
            OR lower(e.title) ILIKE '%' || lower($2) || '%'
            OR (e.slug ILIKE '%' || $3 || '%' AND e.slug ILIKE '%' || $4 || '%')
          )
        ORDER BY
          CASE
            WHEN lower(e.title) = lower($1) THEN 0
            WHEN e.slug ILIKE $1 || '%' THEN 1
            WHEN lower(e.title) ILIKE '%' || lower($2) || '%' THEN 2
            ELSE 3
          END ASC
        LIMIT 1
      `;
      const lookupRes = await db.query(lookupQuery, [rawIdentifier, cleanTitle, w1, w2]);
      if (lookupRes.rows[0]) {
        const fallbackQuery = buildDetailQuery('e.id = $2::uuid');
        const fallbackRes = await db.query(fallbackQuery, [userId, lookupRes.rows[0].id]);
        return fallbackRes.rows[0] || null;
      }
    }

    return null;
  }

  async findPublicEventDescriptionByIdentifier(identifier) {
    const rawIdentifier = String(identifier || '').trim();
    if (!rawIdentifier) return null;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawIdentifier);
    const whereClause = isUuid ? 'e.id = $1::uuid' : 'e.slug = $1';

    const directQuery = `
      SELECT e.id, e.slug, e.description, e.short_description, e.updated_at
      FROM events e
      WHERE e.deleted_at IS NULL
        AND e.approval_status = 'APPROVED'
        AND e.visibility = 'PUBLIC'
        AND ${whereClause}
      LIMIT 1
    `;
    const directRes = await db.query(directQuery, [rawIdentifier]);
    if (directRes.rows[0]) {
      return directRes.rows[0];
    }

    const cleanTitle = rawIdentifier.replace(/[-_]+/g, ' ').trim();
    const noAcc = cleanTitle
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase();
    const words = noAcc.split(/\s+/).filter((w) => w.length > 2);
    const w1 = words[0] || '';
    const w2 = words[words.length - 1] || '';

    const fallbackQuery = `
      SELECT e.id, e.slug, e.description, e.short_description, e.updated_at
      FROM events e
      WHERE e.deleted_at IS NULL
        AND e.approval_status = 'APPROVED'
        AND e.visibility = 'PUBLIC'
        AND (
          e.slug ILIKE $1 || '%'
          OR lower(e.title) = lower($1)
          OR lower(e.title) ILIKE '%' || lower($2) || '%'
          OR (e.slug ILIKE '%' || $3 || '%' AND e.slug ILIKE '%' || $4 || '%')
        )
      ORDER BY
        CASE
          WHEN lower(e.title) = lower($1) THEN 0
          WHEN e.slug ILIKE $1 || '%' THEN 1
          WHEN lower(e.title) ILIKE '%' || lower($2) || '%' THEN 2
          ELSE 3
        END ASC
      LIMIT 1
    `;
    const fallbackRes = await db.query(fallbackQuery, [rawIdentifier, cleanTitle, w1, w2]);
    return fallbackRes.rows[0] || null;
  }

  async findSessionSeats(sessionId, ticketTypeId = null) {
    const params = [sessionId];
    const ticketTypeJoin = ticketTypeId
      ? `
        LEFT JOIN ticket_type_seats tts
          ON tts.seat_id = s.id
         AND tts.ticket_type_id = $2
      `
      : '';
    const ticketTypeWhere = ticketTypeId
      ? `
        AND (
          NOT EXISTS (SELECT 1 FROM ticket_type_seats WHERE ticket_type_id = $2)
          OR tts.ticket_type_id IS NOT NULL
        )
      `
      : '';

    if (ticketTypeId) params.push(ticketTypeId);

    const { rows } = await db.query(
      `
      SELECT
        ss.id AS session_seat_id,
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM order_items oi_sold
            JOIN orders o_sold ON o_sold.id = oi_sold.order_id
            LEFT JOIN tickets t_sold ON t_sold.order_item_id = oi_sold.id
            WHERE COALESCE(t_sold.session_seat_id, oi_sold.session_seat_id) = ss.id
              AND o_sold.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
              AND (t_sold.id IS NULL OR t_sold.status NOT IN ('CANCELLED', 'REFUNDED'))
          ) THEN 'SOLD'
          WHEN ss.status = 'HELD' AND ss.held_until <= now() THEN 'AVAILABLE'
          ELSE ss.status
        END AS status,
        ss.held_until,
        s.id AS seat_id,
        s.row_label,
        s.seat_number,
        s.x_position,
        s.y_position,
        s.is_disabled,
        st.name AS seat_type_name,
        st.color AS seat_type_color,
        sz.id AS zone_id,
        sz.name AS zone_name,
        sz.color AS zone_color,
        COALESCE(seat_ticket_types.ticket_type_ids, '[]'::jsonb) AS ticket_type_ids,
        sm.rows_count,
        sm.cols_count,
        sm.canvas_width,
        sm.canvas_height,
        sm.stage_position,
        sm.custom_stage_x,
        sm.custom_stage_y,
        sm.custom_stage_width,
        sm.custom_stage_height,
        sm.config AS seat_map_config
      FROM session_seats ss
      JOIN event_sessions es ON es.id = ss.event_session_id
      JOIN seats s ON s.id = ss.seat_id
      JOIN seat_maps sm ON sm.id = s.seat_map_id
      LEFT JOIN seat_types st ON st.id = s.seat_type_id
      LEFT JOIN seat_zones sz ON sz.id = s.zone_id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(DISTINCT tts_all.ticket_type_id) AS ticket_type_ids
        FROM ticket_type_seats tts_all
        JOIN ticket_types tt_all ON tt_all.id = tts_all.ticket_type_id
        WHERE tts_all.seat_id = s.id
          AND tt_all.event_session_id = ss.event_session_id
      ) seat_ticket_types ON true
      ${ticketTypeJoin}
      WHERE ss.event_session_id = $1
        AND (es.seat_map_id IS NULL OR s.seat_map_id = es.seat_map_id)
        ${ticketTypeWhere}
      ORDER BY s.row_label ASC, s.seat_number ASC
      `,
      params,
    );
    return rows;
  }

  async ensureSessionSeats(sessionId) {
    await db.query(
      `
      INSERT INTO session_seats (event_session_id, seat_id, status)
      SELECT es.id, s.id, 'AVAILABLE'
      FROM event_sessions es
      JOIN seats s ON s.seat_map_id = es.seat_map_id
      WHERE es.id = $1
        AND COALESCE(s.is_disabled, false) = false
        AND NOT EXISTS (
          SELECT 1
          FROM session_seats ss
          WHERE ss.event_session_id = es.id AND ss.seat_id = s.id
        )
      ON CONFLICT (event_session_id, seat_id) DO NOTHING
      `,
      [sessionId],
    );
  }

  async checkTicketAvailability(eventId, items) {
    const params = [
      eventId,
      JSON.stringify(
        items.map((item) => ({
          ticket_type_id: item.ticket_type_id,
          quantity: Number(item.quantity),
          session_seat_ids: item.session_seat_ids || [],
        })),
      ),
    ];

    const { rows } = await db.query(
      `
      WITH requested AS (
        SELECT
          (item->>'ticket_type_id')::uuid AS ticket_type_id,
          (item->>'quantity')::int AS quantity,
          COALESCE(
            ARRAY(
              SELECT seat_value::uuid
              FROM jsonb_array_elements_text(COALESCE(item->'session_seat_ids', '[]'::jsonb)) AS selected_seat_value(seat_value)
            ),
            ARRAY[]::uuid[]
          ) AS session_seat_ids
        FROM jsonb_array_elements($2::jsonb) AS item
      ),
      ticket_info AS (
        SELECT
          r.ticket_type_id,
          r.quantity AS requested_quantity,
          COALESCE(r.session_seat_ids, ARRAY[]::uuid[]) AS session_seat_ids,
          tt.name,
          tt.quantity AS total_quantity,
          tt.max_per_order,
          tt.sale_start,
          tt.sale_end,
          tt.is_seated,
          tt.event_session_id,
          es.status AS session_status,
          es.start_time AS session_start_time,
          es.end_time AS session_end_time,
          $1::uuid AS requested_event_id,
          e.id AS event_id,
          COALESCE((SELECT MIN(es_all.start_time) FROM event_sessions es_all WHERE es_all.event_id = e.id), e.start_time) AS event_start_time,
          COALESCE((SELECT MAX(es_all.end_time) FROM event_sessions es_all WHERE es_all.event_id = e.id), e.end_time) AS event_end_time,
          e.status AS event_status,
          e.visibility,
          e.approval_status,
          e.display_state,
          e.sales_status,
          e.sales_blocks,
          e.deleted_at,
          e.seating_rules
        FROM requested r
        LEFT JOIN ticket_types tt ON tt.id = r.ticket_type_id
        LEFT JOIN event_sessions es ON es.id = tt.event_session_id
        LEFT JOIN events e ON e.id = es.event_id
      ),
      unseated_usage AS (
        SELECT
          ti.ticket_type_id,
          COALESCE(SUM(
            CASE
              WHEN o.status NOT IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') THEN 0
              WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
              WHEN o.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
              ELSE 0
            END
          ), 0)::int AS sold_quantity,
          COALESCE((
            SELECT SUM(th.quantity)::int
            FROM ticket_holds th
            WHERE th.ticket_type_id = ti.ticket_type_id
              AND th.status = 'ACTIVE'
              AND th.expires_at > now()
          ), 0) AS active_hold_quantity
        FROM ticket_info ti
        LEFT JOIN order_items oi ON oi.ticket_type_id = ti.ticket_type_id
        LEFT JOIN orders o ON o.id = oi.order_id
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*)::int AS total_tickets,
            COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
          FROM tickets t
          WHERE t.order_item_id = oi.id
        ) tk_agg ON true
        GROUP BY ti.ticket_type_id
      ),
      selected_seats AS (
        SELECT
          ti.ticket_type_id,
          ss.id AS session_seat_id,
          CASE
            WHEN EXISTS (
              SELECT 1
              FROM order_items oi_sold
              JOIN orders o_sold ON o_sold.id = oi_sold.order_id
              LEFT JOIN tickets t_sold ON t_sold.order_item_id = oi_sold.id
              WHERE COALESCE(t_sold.session_seat_id, oi_sold.session_seat_id) = ss.id
                AND o_sold.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
                AND (t_sold.id IS NULL OR t_sold.status NOT IN ('CANCELLED', 'REFUNDED'))
            ) THEN 'SOLD'
              WHEN ss.status = 'HELD' AND ss.held_until <= now() THEN 'AVAILABLE'
            ELSE ss.status
          END AS status,
          ss.held_until,
          ss.held_by,
          s.is_disabled,
          s.row_label,
          s.seat_number,
          s.x_position,
          s.y_position,
          EXISTS (SELECT 1 FROM ticket_type_seats tts_any WHERE tts_any.ticket_type_id = ti.ticket_type_id) AS requires_mapping,
          EXISTS (
            SELECT 1
            FROM ticket_type_seats tts
            WHERE tts.ticket_type_id = ti.ticket_type_id
              AND tts.seat_id = s.id
          ) AS has_mapping
        FROM ticket_info ti
        LEFT JOIN LATERAL unnest(ti.session_seat_ids) AS selected_seat(session_seat_id) ON true
        LEFT JOIN session_seats ss
          ON ss.id = selected_seat.session_seat_id
         AND ss.event_session_id = ti.event_session_id
        LEFT JOIN seats s ON s.id = ss.seat_id
        WHERE ti.is_seated = true OR cardinality(ti.session_seat_ids) > 0
      )
      SELECT
        ti.*,
        (ti.total_quantity - COALESCE(uu.sold_quantity, 0) - COALESCE(uu.active_hold_quantity, 0))::int AS available_quantity,
        COALESCE(
          json_agg(
            json_build_object(
              'session_seat_id', selected_seats.session_seat_id,
              'label', concat(COALESCE(selected_seats.row_label, ''), COALESCE(selected_seats.seat_number, '')),
              'status', selected_seats.status,
              'held_until', selected_seats.held_until,
              'held_by', selected_seats.held_by,
              'is_disabled', selected_seats.is_disabled,
              'row_label', selected_seats.row_label,
              'seat_number', selected_seats.seat_number,
              'x_position', selected_seats.x_position,
              'y_position', selected_seats.y_position,
              'requires_mapping', selected_seats.requires_mapping,
              'has_mapping', selected_seats.has_mapping
            )
          ) FILTER (WHERE selected_seats.session_seat_id IS NOT NULL),
          '[]'::json
        ) AS selected_seats,
        ti.display_state,
        ti.sales_status,
        ti.sales_blocks
      FROM ticket_info ti
      LEFT JOIN unseated_usage uu ON uu.ticket_type_id = ti.ticket_type_id
      LEFT JOIN selected_seats ON selected_seats.ticket_type_id = ti.ticket_type_id
      GROUP BY
        ti.ticket_type_id,
        ti.requested_quantity,
        ti.session_seat_ids,
        ti.name,
        ti.total_quantity,
        ti.max_per_order,
        ti.sale_start,
        ti.sale_end,
        ti.is_seated,
        ti.event_session_id,
        ti.session_status,
        ti.session_start_time,
        ti.session_end_time,
        ti.requested_event_id,
        ti.event_id,
        ti.event_start_time,
        ti.event_end_time,
        ti.event_status,
        ti.visibility,
        ti.approval_status,
        ti.display_state,
        ti.sales_status,
        ti.sales_blocks,
        ti.deleted_at,
        ti.seating_rules,
        uu.sold_quantity,
        uu.active_hold_quantity
      `,
      params,
    );

    return rows;
  }


  async findEligibleSeatsForTicketType(ticketTypeId) {
    const { rows } = await db.query(
      `
      SELECT
        ss.id AS session_seat_id,
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM order_items oi_sold
            JOIN orders o_sold ON o_sold.id = oi_sold.order_id
            LEFT JOIN tickets t_sold ON t_sold.order_item_id = oi_sold.id
            WHERE COALESCE(t_sold.session_seat_id, oi_sold.session_seat_id) = ss.id
              AND o_sold.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
              AND (t_sold.id IS NULL OR t_sold.status NOT IN ('CANCELLED', 'REFUNDED'))
          ) THEN 'SOLD'
          WHEN ss.status = 'HELD' AND ss.held_until <= now() THEN 'AVAILABLE'
          ELSE ss.status
        END AS status,
        ss.held_until,
        s.row_label,
        s.seat_number,
        s.x_position,
        s.y_position,
        s.is_disabled,
        EXISTS (
          SELECT 1 FROM ticket_type_seats tts_any WHERE tts_any.ticket_type_id = $1
        ) AS requires_mapping,
        tts.ticket_type_id AS mapped_ticket_type_id
      FROM ticket_types tt
      JOIN event_sessions es ON es.id = tt.event_session_id
      JOIN session_seats ss ON ss.event_session_id = es.id
      JOIN seats s ON s.id = ss.seat_id
      LEFT JOIN ticket_type_seats tts ON tts.seat_id = s.id AND tts.ticket_type_id = tt.id
      WHERE tt.id = $1
        AND (
          NOT EXISTS (SELECT 1 FROM ticket_type_seats WHERE ticket_type_id = tt.id)
          OR tts.ticket_type_id IS NOT NULL
        )
      ORDER BY s.row_label ASC, s.seat_number ASC
      `,
      [ticketTypeId],
    );
    return rows;
  }
  async expireStandaloneSeatHolds(client = db) {
    await client.query(
      `
      WITH expired_sessions AS (
        UPDATE ticket_hold_sessions
        SET status = 'EXPIRED', updated_at = now()
        WHERE status = 'ACTIVE'
          AND expires_at <= now()
        RETURNING id
      ),
      expired AS (
        UPDATE ticket_holds
        SET status = 'EXPIRED', updated_at = now()
        WHERE (status = 'ACTIVE' AND order_id IS NULL AND expires_at <= now())
           OR (hold_id IN (SELECT id FROM expired_sessions) AND status = 'ACTIVE')
        RETURNING session_seat_id
      )
      UPDATE session_seats ss
      SET status = 'AVAILABLE',
          held_by = NULL,
          held_until = NULL,
          order_id = NULL
      FROM expired e
      WHERE ss.id = e.session_seat_id
        AND ss.status = 'HELD'
        AND ss.order_id IS NULL
      `,
    );
  }

  async countPaidTicketsForEvent({ userId, eventId, email = null, phone = null }) {
    const params = [eventId, userId, email, phone];
    const { rows } = await db.query(
      `
      SELECT COALESCE(SUM(oi.quantity), 0)::int AS quantity
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN ticket_types tt ON tt.id = oi.ticket_type_id
      JOIN event_sessions es ON es.id = tt.event_session_id
      WHERE es.event_id = $1
        AND o.status IN ('PAID', 'CONFIRMED')
        AND (
          o.user_id = $2
          OR ($3::text IS NOT NULL AND lower(o.buyer_email) = lower($3::text))
          OR ($4::text IS NOT NULL AND o.buyer_phone = $4::text)
        )
      `,
      params,
    );
    return Number(rows[0]?.quantity || 0);
  }

  async findActiveHoldByUserAndEvent(userId, eventId) {
    if (!userId || !eventId) {
      return { hasActiveHold: false };
    }
    const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
    let resolvedEventId = eventId;
    if (!isUuid(resolvedEventId)) {
      try {
        const evRes = await db.query('SELECT id FROM events WHERE slug = $1 LIMIT 1', [resolvedEventId]);
        resolvedEventId = evRes.rows[0]?.id || null;
      } catch (_) {
        resolvedEventId = null;
      }
    }
    if (!resolvedEventId) {
      return { hasActiveHold: false };
    }

    await this.expireStandaloneSeatHolds();

    let sessionRes = await db.query(
      `
      SELECT id, user_id, event_id, status, expires_at, order_id, created_at, updated_at
      FROM ticket_hold_sessions
      WHERE user_id = $1 AND event_id = $2 AND status = 'ACTIVE'
      LIMIT 1
      `,
      [userId, resolvedEventId],
    );

    let session = sessionRes.rows[0];

    // Fallback: Check if user has active standalone ticket_holds that were created before migration
    if (!session) {
      const legacyHoldRes = await db.query(
        `
        SELECT th.id, th.expires_at, th.ticket_type_id
        FROM ticket_holds th
        JOIN ticket_types tt ON tt.id = th.ticket_type_id
        JOIN event_sessions es ON es.id = tt.event_session_id
        WHERE th.user_id = $1
          AND es.event_id = $2
          AND th.status = 'ACTIVE'
          AND th.order_id IS NULL
          AND th.expires_at > now()
        ORDER BY th.created_at DESC
        LIMIT 1
        `,
        [userId, resolvedEventId],
      );

      if (legacyHoldRes.rows[0]) {
        const legacyExpiresAt = legacyHoldRes.rows[0].expires_at;
        try {
          const newSessionRes = await db.query(
            `
            INSERT INTO ticket_hold_sessions (user_id, event_id, status, expires_at)
            VALUES ($1, $2, 'ACTIVE', $3)
            ON CONFLICT (user_id, event_id) WHERE status = 'ACTIVE'
            DO UPDATE SET updated_at = now()
            RETURNING id, user_id, event_id, status, expires_at, order_id
            `,
            [userId, resolvedEventId, legacyExpiresAt],
          );
          session = newSessionRes.rows[0];

          await db.query(
            `
            UPDATE ticket_holds th
            SET hold_id = $1, event_id = $2
            FROM ticket_types tt
            JOIN event_sessions es ON es.id = tt.event_session_id
            WHERE th.ticket_type_id = tt.id
              AND es.event_id = $2
              AND th.user_id = $3
              AND th.status = 'ACTIVE'
              AND th.order_id IS NULL
            `,
            [session.id, resolvedEventId, userId],
          );
        } catch (_) {}
      }
    }

    if (!session) {
      return { hasActiveHold: false };
    }

    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await this.expireStandaloneSeatHolds();
      return { hasActiveHold: false };
    }

    // Query all items for this active hold
    const itemsRes = await db.query(
      `
      SELECT
        th.id AS hold_item_id,
        th.ticket_type_id,
        th.session_seat_id,
        th.quantity,
        th.order_id,
        tt.name AS ticket_type_name,
        tt.price,
        tt.is_seated,
        tt.event_session_id,
        es.start_time AS session_start_time,
        es.end_time AS session_end_time,
        s.row_label,
        s.seat_number
      FROM ticket_holds th
      JOIN ticket_types tt ON tt.id = th.ticket_type_id
      JOIN event_sessions es ON es.id = tt.event_session_id
      LEFT JOIN session_seats ss ON ss.id = th.session_seat_id
      LEFT JOIN seats s ON s.id = ss.seat_id
      WHERE (th.hold_id = $1 OR (th.user_id = $2 AND th.event_id = $3 AND th.order_id IS NULL))
        AND th.status = 'ACTIVE'
        AND th.expires_at > now()
      `,
      [session.id, userId, resolvedEventId],
    );

    if (itemsRes.rows.length === 0) {
      return { hasActiveHold: false };
    }

    const itemsMap = new Map();
    const remainingItems = [];
    const allSeatIds = [];
    let eventSessionId = null;

    for (const row of itemsRes.rows) {
      eventSessionId = row.event_session_id;
      const seatId = row.session_seat_id;
      const label = (row.row_label || '') + (row.seat_number || '');

      remainingItems.push({
        seatId: seatId || null,
        label: seatId ? label : null,
        ticketTypeId: row.ticket_type_id,
        quantity: Number(row.quantity || 1),
      });

      if (seatId) {
        allSeatIds.push(seatId);
      }

      if (!itemsMap.has(row.ticket_type_id)) {
        itemsMap.set(row.ticket_type_id, {
          ticketType: {
            id: row.ticket_type_id,
            name: row.ticket_type_name,
            price: Number(row.price || 0),
            is_seated: Boolean(row.is_seated),
            event_session_id: row.event_session_id,
          },
          ticket_type_id: row.ticket_type_id,
          ticket_type_name: row.ticket_type_name,
          price: Number(row.price || 0),
          is_seated: Boolean(row.is_seated),
          quantity: 0,
          session_seat_ids: [],
          sessionSeatIds: [],
          seats: [],
        });
      }

      const group = itemsMap.get(row.ticket_type_id);
      group.quantity += Number(row.quantity || 1);
      if (seatId) {
        group.session_seat_ids.push(seatId);
        group.sessionSeatIds.push(seatId);
        group.seats.push({ id: seatId, label });
      }
    }

    return {
      hasActiveHold: true,
      hold: {
        id: session.id,
        eventId: resolvedEventId,
        eventSessionId,
        status: 'ACTIVE',
        expiresAt: session.expires_at,
        remainingSeconds: Math.max(0, Math.floor((new Date(session.expires_at).getTime() - Date.now()) / 1000)),
        orderId: session.order_id || null,
        items: Array.from(itemsMap.values()),
        selectedSeatIds: allSeatIds,
        remainingItems,
      },
    };
  }

  async holdSeats(userId, payload) {
    const client = await db.getClient();
    const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
    let resolvedEventId = payload.event_id;

    try {
      if (resolvedEventId && !isUuid(resolvedEventId)) {
        try {
          const evRes = await client.query('SELECT id FROM events WHERE slug = $1 LIMIT 1', [resolvedEventId]);
          resolvedEventId = evRes.rows[0]?.id || resolvedEventId;
        } catch (_) {}
      }

      await client.query('BEGIN');
      await this.expireStandaloneSeatHolds(client);

      const totalQuantity = (payload.items || []).reduce((sum, it) => sum + Number(it.quantity || 0), 0);
      if (totalQuantity === 0) {
        await client.query('COMMIT');
        return { hold_expires_at: null, hold_seconds: HOLD_SECONDS, seats: [], items: [] };
      }

      // Check for existing ACTIVE hold session for (userId, resolvedEventId)
      const existingSessionRes = await client.query(
        `
        SELECT id, expires_at, status
        FROM ticket_hold_sessions
        WHERE user_id = $1 AND event_id = $2 AND status = 'ACTIVE'
        FOR UPDATE
        `,
        [userId, resolvedEventId],
      );

      let activeSession = existingSessionRes.rows[0] || null;

      if (activeSession && new Date(activeSession.expires_at).getTime() <= Date.now()) {
        await client.query(
          `UPDATE ticket_hold_sessions SET status = 'EXPIRED', updated_at = now() WHERE id = $1`,
          [activeSession.id],
        );
        activeSession = null;
      }

      // Validate ticket types and event rules
      const ticketTypeIds = [...new Set(payload.items.map((item) => item.ticket_type_id))];
      const ticketTypesResult = await client.query(
        `
        SELECT
          tt.id, tt.event_session_id, tt.name, tt.quantity AS total_quantity, tt.max_per_order, tt.sale_start, tt.sale_end, tt.is_seated,
          es.status AS session_status, es.end_time AS session_end_time,
          e.id AS event_id, e.end_time AS event_end_time, e.status AS event_status, e.visibility,
          e.approval_status, e.deleted_at, e.sales_status, e.display_state, e.sales_blocks
        FROM ticket_types tt
        JOIN event_sessions es ON es.id = tt.event_session_id
        JOIN events e ON e.id = es.event_id
        WHERE tt.id = ANY($1::uuid[])
        FOR UPDATE OF tt
        `,
        [ticketTypeIds],
      );

      if (ticketTypesResult.rows.length !== ticketTypeIds.length) {
        throw new AppError('Thông tin vé không hợp lệ.', 400, ErrorCodes.ORDER_INVALID_ITEMS);
      }

      const ticketTypeMap = new Map(ticketTypesResult.rows.map((row) => [row.id, row]));
      const requestedQtyByType = new Map();
      for (const item of payload.items) {
        const key = String(item.ticket_type_id);
        requestedQtyByType.set(key, (requestedQtyByType.get(key) || 0) + Number(item.quantity || 0));
      }
      const now = Date.now();

      for (const item of payload.items) {
        const ticketType = ticketTypeMap.get(item.ticket_type_id);
        const selectedSeatIds = item.session_seat_ids || [];

        if (!ticketType || ticketType.event_id !== resolvedEventId || ticketType.deleted_at) {
          throw new AppError('Sự kiện hiện không khả dụng để đặt vé.', 400, ErrorCodes.EVENT_NOT_AVAILABLE);
        }

        if (ticketType.event_status === 'CANCELLED' || ticketType.event_status === 'ENDED') {
          throw new AppError('Sự kiện đã kết thúc hoặc đã bị hủy.', 400, ErrorCodes.EVENT_NOT_AVAILABLE);
        }

        if (ticketType.display_state === 'SUSPENDED_BY_ADMIN') {
          throw new AppError('Sự kiện đang bị đình chỉ bởi Quản trị viên.', 403, ErrorCodes.SUSPENDED_BY_ADMIN);
        }

        const activeBlocks = Array.isArray(ticketType.sales_blocks)
          ? ticketType.sales_blocks.filter((b) => b && !b.released_at)
          : [];
        const isTicketPaused =
          ticketType.sales_status === 'PAUSED' ||
          activeBlocks.some((b) => {
            if (b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) {
              return String(b.metadata.ticket_type_id) === String(item.ticket_type_id);
            }
            if (b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids)) {
              return b.metadata.session_ids.map(String).includes(String(ticketType.event_session_id));
            }
            if (b.metadata?.scope === 'SEATS') return false;
            return true;
          });

        if (isTicketPaused) {
          const SYSTEM_CODES = ['ORGANIZER_PAUSE', 'HIDE', 'SUSPENDED', 'ADMIN_PAUSE', 'REFUND_OVERDUE', 'CANCELLATION_REQUESTED', 'CANCELLING', 'RESCHEDULE_REQUESTED'];
          const relevantBlocks = activeBlocks.filter((b) => {
            if (b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) {
              return String(b.metadata.ticket_type_id) === String(item.ticket_type_id);
            }
            if (b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids)) {
              return b.metadata.session_ids.map(String).includes(String(ticketType.event_session_id));
            }
            if (b.metadata?.scope === 'SEATS') return false;
            return true;
          });
          const reasons = relevantBlocks
            .map((b) => b.metadata?.note || b.note || b.metadata?.reason)
            .filter((r) => r && !SYSTEM_CODES.includes(String(r).trim()))
            .join(', ');
          throw new AppError(
            `Vé "${ticketType.name}" đang tạm dừng bán${reasons ? ' (Lý do: ' + reasons + ')' : ''}.`,
            400,
            ErrorCodes.SALES_PAUSED,
          );
        }

        const effectiveSalesStatus =
          ticketType.event_status === 'PUBLISHED' && (!ticketType.sales_status || ticketType.sales_status === 'NOT_STARTED')
            ? 'ON_SALE'
            : ticketType.sales_status;

        if (
          effectiveSalesStatus !== 'ON_SALE' ||
          ticketType.event_status !== 'PUBLISHED' ||
          ticketType.visibility !== 'PUBLIC' ||
          ticketType.approval_status !== 'APPROVED' ||
          !['UPCOMING', 'ONGOING'].includes(ticketType.session_status)
        ) {
          throw new AppError('Sự kiện hiện không khả dụng để đặt vé.', 400, ErrorCodes.SALES_PAUSED);
        }

        if (ticketType.sales_status === 'NOT_STARTED' && ticketType.event_status === 'PUBLISHED') {
          await client.query("UPDATE events SET sales_status = 'ON_SALE', updated_at = NOW() WHERE id = $1", [ticketType.event_id]);
        }

        const eventEnd = ticketType.event_end_time ? new Date(ticketType.event_end_time).getTime() : null;
        const sessionEnd = ticketType.session_end_time ? new Date(ticketType.session_end_time).getTime() : null;
        const saleStart = ticketType.sale_start ? new Date(ticketType.sale_start).getTime() : null;
        const saleEnd = ticketType.sale_end ? new Date(ticketType.sale_end).getTime() : null;
        if ((eventEnd && eventEnd < now) || (sessionEnd && sessionEnd < now)) {
          throw new AppError('Sự kiện hoặc suất diễn đã kết thúc, không thể bán vé.', 400, ErrorCodes.ORDER_TICKET_SALE_CLOSED);
        }
        if ((saleStart && saleStart > now) || (saleEnd && saleEnd < now)) {
          throw new AppError(`Vé "${ticketType.name}" hiện chưa mở bán hoặc đã ngừng bán.`, 400, ErrorCodes.ORDER_TICKET_SALE_CLOSED);
        }
        if ((ticketType.is_seated || selectedSeatIds.length > 0) && selectedSeatIds.length !== Number(item.quantity)) {
          throw new AppError('Số ghế đã chọn không khớp với số lượng vé.', 400, ErrorCodes.ORDER_INVALID_ITEMS);
        }
        const totalRequestedForType = requestedQtyByType.get(String(item.ticket_type_id)) || Number(item.quantity);
        if (ticketType.max_per_order && totalRequestedForType > Number(ticketType.max_per_order)) {
          throw new AppError(`Bạn chỉ được phép mua tối đa ${Number(ticketType.max_per_order)} vé cho loại vé này trong một đơn hàng.`, 400, ErrorCodes.ORDER_INVALID_ITEMS);
        }
      }

      // Check current items held by active session (if any)
      let currentSessionItems = [];
      if (activeSession) {
        const curItemsRes = await client.query(
          `SELECT id, ticket_type_id, session_seat_id, quantity FROM ticket_holds WHERE hold_id = $1 AND status = 'ACTIVE'`,
          [activeSession.id],
        );
        currentSessionItems = curItemsRes.rows;
      }

      // Check if requested items are identical to currently held items
      const requestedSeatIds = payload.items.flatMap((item) => item.session_seat_ids || []);
      const currentSeatIds = currentSessionItems.map((r) => r.session_seat_id).filter(Boolean);
      const isIdenticalSeats =
        requestedSeatIds.length === currentSeatIds.length &&
        requestedSeatIds.every((id) => currentSeatIds.includes(id));

      const isIdenticalGA = payload.items.every((it) => {
        if (it.session_seat_ids && it.session_seat_ids.length > 0) return true;
        const match = currentSessionItems.find((ci) => ci.ticket_type_id === it.ticket_type_id && !ci.session_seat_id);
        return match && Number(match.quantity) === Number(it.quantity);
      });

      if (activeSession && isIdenticalSeats && isIdenticalGA) {
        // Return existing hold session without extending expires_at
        await client.query('COMMIT');
        const remainingSeconds = Math.max(0, Math.floor((new Date(activeSession.expires_at).getTime() - Date.now()) / 1000));
        return {
          hold_id: activeSession.id,
          hold_expires_at: activeSession.expires_at,
          hold_seconds: remainingSeconds,
          seats: requestedSeatIds,
          is_existing_hold: true,
        };
      }

      // Determine hold expiration: If updating existing session, KEEP existing expires_at; if new, compute now + 15m
      let expiresAt;
      let sessionId;

      if (activeSession) {
        sessionId = activeSession.id;
        expiresAt = activeSession.expires_at;
      } else {
        const expResult = await client.query(`SELECT now() + ($1 * interval '1 second') AS expired_at`, [HOLD_SECONDS]);
        const defaultExpiresAt = expResult.rows[0].expired_at;
        expiresAt = defaultExpiresAt;

        if (payload?.supersede_order_id) {
          const oldOrderRes = await client.query(
            `SELECT expired_at FROM orders WHERE id = $1 AND user_id = $2 LIMIT 1`,
            [payload.supersede_order_id, userId],
          );
          const oldExpiredAt = oldOrderRes.rows[0]?.expired_at;
          if (oldExpiredAt) {
            const oldMs = new Date(oldExpiredAt).getTime();
            if (oldMs <= Date.now()) {
              throw new AppError(
                'Thời gian giữ vé (15 phút) đã hết hạn. Vui lòng chọn lại ghế/vé.',
                409,
                ErrorCodes.ORDER_TICKET_UNAVAILABLE,
              );
            }
            if (oldMs < new Date(defaultExpiresAt).getTime()) {
              expiresAt = oldExpiredAt;
            }
          }
        }

        const insertSessionRes = await client.query(
          `
          INSERT INTO ticket_hold_sessions (user_id, event_id, status, expires_at)
          VALUES ($1, $2, 'ACTIVE', $3)
          ON CONFLICT (user_id, event_id) WHERE status = 'ACTIVE'
          DO UPDATE SET updated_at = NOW()
          RETURNING id, expires_at
          `,
          [userId, resolvedEventId, expiresAt],
        );
        sessionId = insertSessionRes.rows[0].id;
        expiresAt = insertSessionRes.rows[0].expires_at;
      }

      // Validate inventory and prepare new held items
      const heldSeats = [];
      const heldItems = [];
      const newSeatIds = [];

      for (const item of payload.items) {
        const ticketType = ticketTypeMap.get(item.ticket_type_id);
        const selectedSeatIds = item.session_seat_ids || [];

        if (ticketType.is_seated || selectedSeatIds.length > 0) {
          const hasSeatMapping = await client.query(
            'SELECT EXISTS (SELECT 1 FROM ticket_type_seats WHERE ticket_type_id = $1) AS has_mapping',
            [item.ticket_type_id],
          );
          const requiresMapping = Boolean(hasSeatMapping.rows[0]?.has_mapping);

          const seatsResult = await client.query(
            `
            SELECT
              ss.id, ss.status, ss.held_by, ss.held_until, ss.order_id,
              s.is_disabled, s.row_label, s.seat_number,
              tts.ticket_type_id AS mapped_ticket_type_id,
              EXISTS (
                SELECT 1
                FROM order_items oi_sold
                JOIN orders o_sold ON o_sold.id = oi_sold.order_id
                LEFT JOIN tickets t_sold ON t_sold.order_item_id = oi_sold.id
                WHERE COALESCE(t_sold.session_seat_id, oi_sold.session_seat_id) = ss.id
                  AND o_sold.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
                  AND (t_sold.id IS NULL OR t_sold.status NOT IN ('CANCELLED', 'REFUNDED'))
              ) AS has_paid_ticket
            FROM session_seats ss
            JOIN seats s ON s.id = ss.seat_id
            LEFT JOIN ticket_type_seats tts ON tts.seat_id = s.id AND tts.ticket_type_id = $2
            WHERE ss.id = ANY($1::uuid[])
              AND ss.event_session_id = $3
            FOR UPDATE OF ss
            `,
            [selectedSeatIds, item.ticket_type_id, ticketType.event_session_id],
          );

          if (seatsResult.rows.length !== selectedSeatIds.length) {
            throw new AppError('Một hoặc nhiều ghế đã chọn không hợp lệ.', 400, ErrorCodes.ORDER_INVALID_ITEMS);
          }

          for (const seat of seatsResult.rows) {
            const heldByOther =
              seat.status === 'HELD' &&
              seat.held_until &&
              new Date(seat.held_until).getTime() > now &&
              (String(seat.held_by) !== String(userId) || Boolean(seat.order_id));

            if (
              seat.is_disabled ||
              seat.has_paid_ticket ||
              ['SOLD', 'BLOCKED', 'BOOKED', 'LOCKED'].includes(seat.status) ||
              heldByOther ||
              (requiresMapping && !seat.mapped_ticket_type_id)
            ) {
              throw new AppError('Rất tiếc, ghế bạn chọn vừa có người đặt. Vui lòng chọn ghế khác.', 409, ErrorCodes.ORDER_TICKET_UNAVAILABLE);
            }
            newSeatIds.push(seat.id);
            heldSeats.push({
              session_seat_id: seat.id,
              label: `${seat.row_label || ''}${seat.seat_number || ''}`,
              ticket_type_id: item.ticket_type_id,
            });
          }
        } else {
          // General Admission ticket: Verify stock availability in transaction (Section 9)
          const gaAvailabilityRes = await client.query(
            `
            SELECT
              COALESCE(SUM(
                CASE
                  WHEN o.status NOT IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED') THEN 0
                  WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
                  WHEN o.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
                  ELSE 0
                END
              ), 0)::int AS sold_quantity,
              COALESCE((
                SELECT SUM(th.quantity)::int
                FROM ticket_holds th
                WHERE th.ticket_type_id = $1
                  AND th.status = 'ACTIVE'
                  AND th.expires_at > now()
                  AND (th.hold_id IS DISTINCT FROM $2::uuid)
              ), 0) AS other_active_hold_quantity
            FROM order_items oi
            JOIN orders o ON o.id = oi.order_id
            LEFT JOIN LATERAL (
              SELECT
                COUNT(*)::int AS total_tickets,
                COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
              FROM tickets t
              WHERE t.order_item_id = oi.id
            ) tk_agg ON true
            WHERE oi.ticket_type_id = $1
            `,
            [item.ticket_type_id, sessionId],
          );

          const sold = Number(gaAvailabilityRes.rows[0]?.sold_quantity || 0);
          const otherHolds = Number(gaAvailabilityRes.rows[0]?.other_active_hold_quantity || 0);
          const totalQty = Number(ticketType.total_quantity || 0);
          const availableGA = totalQty - sold - otherHolds;
          const totalRequestedForType = requestedQtyByType.get(String(item.ticket_type_id)) || Number(item.quantity);

          if (totalRequestedForType > availableGA) {
            throw new AppError(`Loại vé "${ticketType.name}" chỉ còn ${Math.max(0, availableGA)} vé khả dụng.`, 409, ErrorCodes.ORDER_TICKET_UNAVAILABLE);
          }
        }
      }

      // Safe update: If updating existing hold, release previous seats not in new selection
      if (activeSession) {
        const oldSeatIds = currentSessionItems.map((r) => r.session_seat_id).filter(Boolean);
        const seatsToRelease = oldSeatIds.filter((id) => !newSeatIds.includes(id));

        if (seatsToRelease.length > 0) {
          await client.query(
            `
            UPDATE session_seats
            SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
            WHERE id = ANY($1::uuid[]) AND held_by = $2 AND status = 'HELD'
            `,
            [seatsToRelease, userId],
          );
        }

        // Mark previous hold items as RELEASED
        await client.query(
          `
          UPDATE ticket_holds
          SET status = 'RELEASED', released_at = now(), updated_at = now()
          WHERE hold_id = $1 AND status = 'ACTIVE'
          `,
          [sessionId],
        );
      }

      // Reserve seats in session_seats (strict status guard to avoid clobbering BLOCKED/SOLD/order-bound seats)
      if (newSeatIds.length > 0) {
        const seatLockRes = await client.query(
          `
          UPDATE session_seats
          SET status = 'HELD', held_by = $2, held_until = $3, order_id = NULL
          WHERE id = ANY($1::uuid[])
            AND (
              status = 'AVAILABLE'
              OR (status = 'HELD' AND (held_until <= now() OR (held_by = $2 AND order_id IS NULL)))
            )
          `,
          [newSeatIds, userId, expiresAt],
        );
        if (seatLockRes.rowCount !== newSeatIds.length) {
          throw new AppError('Một hoặc nhiều ghế bạn chọn hiện không khả dụng.', 409, ErrorCodes.ORDER_TICKET_UNAVAILABLE);
        }
      }

      // Insert new rows into ticket_holds
      for (const item of payload.items) {
        const ticketType = ticketTypeMap.get(item.ticket_type_id);
        const selectedSeatIds = item.session_seat_ids || [];

        if (ticketType.is_seated || selectedSeatIds.length > 0) {
          for (const seatId of selectedSeatIds) {
            await client.query(
              `
              INSERT INTO ticket_holds (user_id, event_id, hold_id, ticket_type_id, session_seat_id, quantity, order_id, expires_at, status)
              VALUES ($1, $2, $3, $4, $5, 1, NULL, $6, 'ACTIVE')
              `,
              [userId, resolvedEventId, sessionId, item.ticket_type_id, seatId, expiresAt],
            );
          }
        } else {
          await client.query(
            `
            INSERT INTO ticket_holds (user_id, event_id, hold_id, ticket_type_id, session_seat_id, quantity, order_id, expires_at, status)
            VALUES ($1, $2, $3, $4, NULL, $5, NULL, $6, 'ACTIVE')
            `,
            [userId, resolvedEventId, sessionId, item.ticket_type_id, item.quantity, expiresAt],
          );
          heldItems.push({
            ticket_type_id: item.ticket_type_id,
            quantity: item.quantity,
          });
        }
      }

      await client.query(
        `UPDATE ticket_hold_sessions SET updated_at = now() WHERE id = $1`,
        [sessionId],
      );

      await client.query('COMMIT');

      const remainingSeconds = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
      return {
        hold_id: sessionId,
        hold_expires_at: expiresAt,
        hold_seconds: remainingSeconds,
        seats: heldSeats,
        items: heldItems,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async releaseSeatHolds(userId, payload = {}) {
    if (!userId) {
      return { released_count: 0 };
    }
    const client = await db.getClient();
    const seatIds = payload?.session_seat_ids || [];
    let eventId = payload?.event_id || null;
    const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

    try {
      if (eventId && !isUuid(eventId)) {
        try {
          const evRes = await client.query('SELECT id FROM events WHERE slug = $1 LIMIT 1', [eventId]);
          eventId = evRes.rows[0]?.id || null;
        } catch (_) {
          eventId = null;
        }
      }

      await client.query('BEGIN');
      await this.expireStandaloneSeatHolds(client);

      // Cancel ticket_hold_sessions
      if (eventId) {
        await client.query(
          `
          UPDATE ticket_hold_sessions
          SET status = 'CANCELLED', released_at = now(), updated_at = now()
          WHERE user_id = $1
            AND event_id = $2
            AND status = 'ACTIVE'
          `,
          [userId, eventId],
        );
      }

      // Cancel ticket_holds
      await client.query(
        `
        UPDATE ticket_holds th
        SET status = 'CANCELLED', released_at = now(), updated_at = now()
        FROM ticket_types tt
        JOIN event_sessions es ON es.id = tt.event_session_id
        WHERE th.ticket_type_id = tt.id
          AND ($1::uuid IS NULL OR es.event_id = $1::uuid)
          AND th.user_id = $2
          AND th.order_id IS NULL
          AND th.status = 'ACTIVE'
          AND (array_length($3::uuid[], 1) IS NULL OR th.session_seat_id = ANY($3::uuid[]))
        `,
        [eventId, userId, seatIds],
      );

      const releasedResult = await client.query(
        `
        UPDATE session_seats ss
        SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
        FROM event_sessions es
        WHERE ss.event_session_id = es.id
          AND ($1::uuid IS NULL OR es.event_id = $1::uuid)
          AND ss.held_by = $2
          AND ss.order_id IS NULL
          AND ss.status = 'HELD'
          AND (array_length($3::uuid[], 1) IS NULL OR ss.id = ANY($3::uuid[]))
        RETURNING ss.id
        `,
        [eventId, userId, seatIds],
      );

      await client.query('COMMIT');
      return { released_count: releasedResult.rowCount };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findFavoriteEvents(userId) {
    const query = `
      SELECT ${EVENT_CARD_SELECT}, NULL AS favorited_at
      FROM events e
      ${EVENT_CARD_JOINS}
      WHERE e.id = ANY(COALESCE((SELECT favorite_event_ids FROM users WHERE id = $1), '{}'::uuid[]))
        AND ${PUBLIC_EVENT_WHERE}
      ORDER BY e.start_time ASC
    `;
    const { rows } = await db.query(query, [userId]);
    return rows;
  }

  async findFavorite(userId, eventId) {
    const { rows } = await db.query(
      `SELECT id FROM users WHERE id = $1 AND $2::uuid = ANY(COALESCE(favorite_event_ids, '{}'))`,
      [userId, eventId],
    );
    return rows[0] ? { user_id: userId, event_id: eventId } : null;
  }

  async createFavorite(userId, eventId) {
    await db.query(
      `UPDATE users
       SET favorite_event_ids = array_append(COALESCE(favorite_event_ids, '{}'), $2::uuid)
       WHERE id = $1 AND NOT ($2::uuid = ANY(COALESCE(favorite_event_ids, '{}')))`,
      [userId, eventId],
    );
    return { user_id: userId, event_id: eventId };
  }

  async deleteFavorite(userId, eventId) {
    await db.query(
      `UPDATE users
       SET favorite_event_ids = array_remove(COALESCE(favorite_event_ids, '{}'), $2::uuid)
       WHERE id = $1`,
      [userId, eventId],
    );
    return true;
  }

  async findByOrganizer(userId) {
    try {
      if (!userId) {
        console.error('findByOrganizer: userId is undefined');
        return [];
      }

      // 1. Get user roles to see if they are admin/staff
      const roleQuery = `
        SELECT r.name
        FROM user_roles ur
        JOIN roles r ON ur.role_id = r.id
        WHERE ur.user_id = $1
      `;
      const { rows: roles } = await db.query(roleQuery, [userId]);
      const isAdmin = roles.some(r => r.name === 'ADMIN' || r.name === 'STAFF');

      // 2. Find the organizer record for this user
      const organizer = await this.findOrganizerByUserId(userId);

      let query;
      let params;

      if (isAdmin) {
        // Admins can see all events for management
        query = `
          SELECT e.id, e.title, e.slug, e.status, e.start_time, e.end_time
          FROM events e
          WHERE e.deleted_at IS NULL
          ORDER BY e.created_at DESC
        `;
        params = [];
      } else if (organizer) {
        // Organizers see their own events.
        query = `
          SELECT e.id, e.title, e.slug, e.status, e.start_time, e.end_time
          FROM events e
          LEFT JOIN organizers o ON o.id = e.organizer_id
          WHERE (e.organizer_id = $1 OR o.user_id = $2)
            AND e.deleted_at IS NULL
          ORDER BY e.created_at DESC
        `;
        params = [organizer.id, userId];
      } else {
        // Last resort: just try to match user_id directly
        query = `
          SELECT e.id, e.title, e.slug, e.status, e.start_time, e.end_time
          FROM events e
          WHERE e.organizer_id::text = $1
            AND e.deleted_at IS NULL
          ORDER BY e.created_at DESC
        `;
        params = [userId];
      }

      const { rows } = await db.query(query, params);
      return rows;
    } catch (error) {
      console.error('Error in findByOrganizer:', error);
      throw error;
    }
  }

  async findOrganizerByUserId(userId) {
    const { rows } = await db.query(
      `
      SELECT id, user_id, organization_name, status
      FROM organizers
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId],
    );
    return rows[0];
  }

  /**
   * Fetch multiple public events by IDs — used by recommendation service.
   * Returns only PUBLISHED + APPROVED events to prevent serving stale recommendations.
   */
  async findPublicEventsByIds(eventIds, userId = null) {
    if (!eventIds || eventIds.length === 0) return [];

    const placeholders = eventIds.map((_, i) => `$${i + 2}`).join(', ');
    const { rows } = await db.query(
      `SELECT ${EVENT_CARD_SELECT}
       FROM events e
       ${EVENT_CARD_JOINS}
       WHERE e.id IN (${placeholders})
         AND ${PUBLIC_EVENT_WHERE}`,
      [userId, ...eventIds],
    );
    return rows;
  }
}

module.exports = new EventsRepository();
