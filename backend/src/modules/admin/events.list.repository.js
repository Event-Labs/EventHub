const db = require('../../infrastructure/database/db.client');

// Real event_status_enum values in the DB (no REJECTED in status enum)
const REAL_STATUS_FILTERS = new Set([
  'DRAFT',
  'PENDING_REVIEW',
  'PUBLISHED',
  'CANCELLED',
  'COMPLETED',
]);

function buildWhere(upper) {
  switch (upper) {
    case 'ALL':
      return {
        listClause:  `e.deleted_at IS NULL`,
        countClause: `e.deleted_at IS NULL`,
        listArgs:  [],
        countArgs: [],
      };
    case 'REJECTED':
      return {
        listClause:  `e.deleted_at IS NULL AND e.status = 'HIDDEN' AND e.approval_status = 'REJECTED'`,
        countClause: `e.deleted_at IS NULL AND e.status = 'HIDDEN' AND e.approval_status = 'REJECTED'`,
        listArgs:  [],   // appended after [limit, offset]
        countArgs: [],
      };
    case 'SUSPENDED':
    case 'SUSPENDED_BY_ADMIN':
      return {
        listClause:  `e.deleted_at IS NULL AND e.display_state = 'SUSPENDED_BY_ADMIN'`,
        countClause: `e.deleted_at IS NULL AND e.display_state = 'SUSPENDED_BY_ADMIN'`,
        listArgs:  [],
        countArgs: [],
      };
    case 'HIDDEN':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.status = 'HIDDEN' OR e.display_state = 'SUSPENDED_BY_ADMIN')`,
        countClause: `e.deleted_at IS NULL AND (e.status = 'HIDDEN' OR e.display_state = 'SUSPENDED_BY_ADMIN')`,
        listArgs:  [],
        countArgs: [],
      };
    case 'PENDING_REVIEW':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.status = 'PENDING_REVIEW' OR e.pending_revision IS NOT NULL OR EXISTS (SELECT 1 FROM event_reschedule_requests rr WHERE rr.event_id = e.id AND rr.status = 'PENDING_REVIEW')) AND (e.cancel_request IS NULL OR e.cancel_request->>'status' != 'PENDING') AND COALESCE(e.display_state, 'VISIBLE') != 'SUSPENDED_BY_ADMIN'`,
        countClause: `e.deleted_at IS NULL AND (e.status = 'PENDING_REVIEW' OR e.pending_revision IS NOT NULL OR EXISTS (SELECT 1 FROM event_reschedule_requests rr WHERE rr.event_id = e.id AND rr.status = 'PENDING_REVIEW')) AND (e.cancel_request IS NULL OR e.cancel_request->>'status' != 'PENDING') AND COALESCE(e.display_state, 'VISIBLE') != 'SUSPENDED_BY_ADMIN'`,
        listArgs:  [],
        countArgs: [],
      };
    case 'CANCEL_REQUESTS':
    case 'CANCELLATION_REQUESTS':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'PENDING')`,
        countClause: `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'PENDING')`,
        listArgs:  [],
        countArgs: [],
      };
    case 'RESCHEDULE_REQUESTS':
      return {
        listClause:  `e.deleted_at IS NULL AND EXISTS (SELECT 1 FROM event_reschedule_requests rr WHERE rr.event_id = e.id AND rr.status IN ('PENDING_REVIEW', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'))`,
        countClause: `e.deleted_at IS NULL AND EXISTS (SELECT 1 FROM event_reschedule_requests rr WHERE rr.event_id = e.id AND rr.status IN ('PENDING_REVIEW', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'))`,
        listArgs:  [],
        countArgs: [],
      };
    case 'CANCEL_ALL':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL OR e.status = 'CANCELLED')`,
        countClause: `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL OR e.status = 'CANCELLED')`,
        listArgs:  [],
        countArgs: [],
      };
    case 'CANCELLED':
    case 'CANCEL_APPROVED':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.status = 'CANCELLED' OR (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'APPROVED'))`,
        countClause: `e.deleted_at IS NULL AND (e.status = 'CANCELLED' OR (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'APPROVED'))`,
        listArgs:  [],
        countArgs: [],
      };
    case 'CANCEL_REJECTED':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'REJECTED')`,
        countClause: `e.deleted_at IS NULL AND (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'REJECTED')`,
        listArgs:  [],
        countArgs: [],
      };
    case 'PUBLISHED':
      return {
        listClause:  `e.deleted_at IS NULL AND (e.status = 'PUBLISHED' OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')) AND COALESCE(e.display_state, 'VISIBLE') != 'SUSPENDED_BY_ADMIN'`,
        countClause: `e.deleted_at IS NULL AND (e.status = 'PUBLISHED' OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')) AND COALESCE(e.display_state, 'VISIBLE') != 'SUSPENDED_BY_ADMIN'`,
        listArgs:  [],
        countArgs: [],
      };
    default: {
      const safeStatus = REAL_STATUS_FILTERS.has(upper) ? upper : 'PENDING_REVIEW';
      return {
        // list query: $1=limit, $2=offset, $3=status
        listClause:  `e.deleted_at IS NULL AND e.status = $3`,
        // count query: $1=status
        countClause: `e.deleted_at IS NULL AND e.status = $1`,
        listArgs:  [safeStatus],   // will be spread as the 3rd arg
        countArgs: [safeStatus],
      };
    }
  }
}

class EventsListAdminRepository {
  async findEvents({ page, limit, status, view }) {
    const offset = (page - 1) * limit;
    const upper = status ? status.toUpperCase() : 'PENDING_REVIEW';
    const { listClause, countClause, listArgs, countArgs } = buildWhere(upper);

    // The review table needs status flags, not revision bodies or per-ticket sales.
    const summary = view === 'summary';
    const viewFields = summary ? `
        CASE WHEN e.pending_revision IS NOT NULL THEN json_build_object(
          'status', e.pending_revision->>'status', 'submitted_at', e.pending_revision->>'submitted_at'
        ) END AS pending_revision,
        CASE WHEN e.cancel_request IS NOT NULL THEN json_build_object(
          'status', e.cancel_request->>'status', 'requested_at', e.cancel_request->>'requested_at'
        ) END AS cancel_request` : `
        e.pending_revision, e.cancel_request,
        e.short_description, e.description, e.banner_url, e.format, e.visibility, e.tags,
        e.end_time, e.updated_at, e.organizer_id, e.sales_status, e.sales_blocks,
        e.review_note, e.reviewed_at, c.name AS category_name, ou.email AS organizer_email,
        COALESCE(session_summary.items, '[]'::json) AS sessions,
        COALESCE(ticket_summary.items, '[]'::json) AS ticket_types`;
    const detailJoins = summary ? '' : `
      LEFT JOIN event_categories c ON c.id = e.category_id
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', sess.id,
            'session_name', sess.session_name,
            'start_time', sess.start_time,
            'end_time', sess.end_time,
            'venue_name', v.name,
            'address_line', v.address_line,
            'city', v.city,
            'seat_map_id', sess.seat_map_id
          )
          ORDER BY sess.start_time ASC
        ) AS items
        FROM event_sessions sess
        LEFT JOIN venues v ON v.id = sess.venue_id
        WHERE sess.event_id = e.id
      ) session_summary ON true
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', tt.id,
            'event_session_id', tt.event_session_id,
            'session_name', tt.session_name,
            'name', tt.name,
            'description', tt.description,
            'price', tt.price,
            'quantity', tt.quantity,
            'sold_quantity', COALESCE(sold.sold_quantity, 0),
            'is_seated', tt.is_seated
          )
          ORDER BY tt.price ASC, tt.name ASC
        ) AS items
        FROM (
          SELECT DISTINCT ON (tt_inner.event_session_id, tt_inner.name, tt_inner.price, tt_inner.is_seated)
            tt_inner.id,
            tt_inner.event_session_id,
            sess_inner.session_name,
            tt_inner.name,
            tt_inner.description,
            tt_inner.price,
            tt_inner.quantity,
            tt_inner.is_seated
          FROM event_sessions sess_inner
          JOIN ticket_types tt_inner ON tt_inner.event_session_id = sess_inner.id
          WHERE sess_inner.event_id = e.id
          ORDER BY tt_inner.event_session_id, tt_inner.name, tt_inner.price, tt_inner.is_seated, tt_inner.created_at DESC
        ) tt
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(
            CASE
              WHEN tk_agg.total_tickets > 0 THEN tk_agg.active_tickets
              WHEN ord.status IN ('PAID', 'CONFIRMED') THEN oi.quantity
              ELSE 0
            END
          ), 0)::int AS sold_quantity
          FROM order_items oi
          JOIN orders ord ON ord.id = oi.order_id
          LEFT JOIN LATERAL (
            SELECT
              COUNT(*)::int AS total_tickets,
              COUNT(*) FILTER (WHERE t.status NOT IN ('REFUNDED', 'CANCELLED'))::int AS active_tickets
            FROM tickets t
            WHERE t.order_item_id = oi.id
          ) tk_agg ON true
          WHERE oi.ticket_type_id = tt.id
            AND ord.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        ) sold ON true
      ) ticket_summary ON true`;

    const listQuery = `
      SELECT
        e.id,
        e.title,
        e.slug,
        e.thumbnail_url,
        e.start_time,
        e.created_at,
        e.status,
        e.display_state,
        e.approval_status,
        ${viewFields},
        (
          SELECT json_build_object(
            'id', rr.id,
            'scope', rr.scope,
            'status', rr.status,
            'affected_sessions_count', rr.affected_sessions_count,
            'affected_tickets_count', rr.affected_tickets_count,
            'created_at', rr.created_at
          )
          FROM event_reschedule_requests rr
          WHERE rr.event_id = e.id
            AND rr.status IN ('PENDING_REVIEW', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) AS active_reschedule_request,
        COALESCE(o.organization_name, ou.full_name) AS organizer_name,
        COALESCE(org_sub.priority_support, false) AS is_priority_support,
        org_sub.plan_name AS organizer_plan_name,
        GREATEST(
          e.created_at,
          COALESCE(NULLIF(e.cancel_request->>'requested_at', '')::timestamptz, e.created_at),
          COALESCE(NULLIF(e.pending_revision->>'submitted_at', '')::timestamptz, e.created_at),
          COALESCE((SELECT MAX(rr.created_at) FROM event_reschedule_requests rr WHERE rr.event_id = e.id), e.created_at)
        ) AS request_date
      FROM events e
      JOIN organizers o ON o.id = e.organizer_id
      LEFT JOIN users ou ON ou.id = o.user_id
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
      ${detailJoins}
      WHERE ${listClause}
      ORDER BY
        CASE
          WHEN EXISTS (SELECT 1 FROM event_reschedule_requests rr WHERE rr.event_id = e.id AND rr.status = 'PENDING_REVIEW') THEN 0
          WHEN (e.cancel_request IS NOT NULL AND e.cancel_request->>'status' = 'PENDING') THEN 1
          WHEN (e.status = 'PENDING_REVIEW' OR e.pending_revision IS NOT NULL) THEN 2
          ELSE 3
        END ASC,
        COALESCE(org_sub.priority_support, false) DESC,
        GREATEST(
          e.created_at,
          COALESCE(NULLIF(e.cancel_request->>'requested_at', '')::timestamptz, e.created_at),
          COALESCE(NULLIF(e.pending_revision->>'submitted_at', '')::timestamptz, e.created_at),
          COALESCE((SELECT MAX(rr.created_at) FROM event_reschedule_requests rr WHERE rr.event_id = e.id), e.created_at)
        ) DESC
      LIMIT $1 OFFSET $2
    `;

    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM events e
      WHERE ${countClause}
    `;

    const [listRes, countRes] = await Promise.all([
      db.query(listQuery, [limit, offset, ...listArgs]),
      db.query(countQuery, countArgs),
    ]);

    return {
      items: listRes.rows,
      total: countRes.rows[0]?.total ?? 0,
    };
  }
}

module.exports = new EventsListAdminRepository();
