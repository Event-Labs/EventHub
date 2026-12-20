const db = require('../../infrastructure/database/db.client');
const logger = require('../../core/logger');

class EventsAdminRepository {
  async findByIdForAdmin(eventId) {
    const { rows } = await db.query(
      `
      SELECT
        e.id,
        e.title,
        e.short_description,
        e.description,
        e.thumbnail_url,
        e.banner_url,
        e.category_id,
        c.name AS category_name,
        e.format,
        e.tags,
        e.visibility,
        e.additional_terms,
        e.require_attendee_info,
        e.start_time,
        e.end_time,
        e.seating_rules,
        e.refund_policy,
        COALESCE(e.refund_policy->'permit_files', '[]'::jsonb) AS permits,
        e.organizer_id,
        e.status,
        e.display_state,
        e.sales_status,
        e.sales_blocks,
        e.pending_revision,
        e.revision_history,
        e.cancel_request,
        (
          SELECT COALESCE(json_agg(
            json_build_object(
              'id', rr.id,
              'scope', rr.scope,
              'status', rr.status,
              'reason_code', rr.reason_code,
              'affected_sessions_count', rr.affected_sessions_count,
              'affected_tickets_count', rr.affected_tickets_count,
              'created_at', rr.created_at
            )
            ORDER BY rr.created_at DESC
          ), '[]'::json)
          FROM event_reschedule_requests rr
          WHERE rr.event_id = e.id
        ) AS reschedule_requests,
        (
          SELECT json_build_object(
            'id', rr.id,
            'scope', rr.scope,
            'status', rr.status,
            'reason_code', rr.reason_code,
            'reason_note', rr.reason_note,
            'affected_sessions_count', rr.affected_sessions_count,
            'affected_tickets_count', rr.affected_tickets_count,
            'affected_orders_count', rr.affected_orders_count,
            'affected_customers_count', rr.affected_customers_count,
            'created_at', rr.created_at
          )
          FROM event_reschedule_requests rr
          WHERE rr.event_id = e.id
            AND rr.status IN ('PENDING_REVIEW', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) AS active_reschedule_request,
        e.approval_status,
        e.review_note,
        o.user_id AS organizer_user_id,
        COALESCE(u.email, o.business_email, '') AS organizer_email,
        COALESCE(u.full_name, o.organization_name, '') AS organizer_name,
        COALESCE(o.business_phone, u.phone, '') AS organizer_phone,
        COALESCE(org_sub.priority_support, false) AS is_priority_support,
        org_sub.plan_name AS organizer_plan_name,
        fin_summary.paid_orders_count,
        fin_summary.total_paid_amount,
        fin_summary.issued_tickets_count,
        venue_summary.venue_name,
        venue_summary.address AS address,
        venue_summary.city,
        venue_summary.district,
        venue_summary.venue,
        COALESCE(session_summary.items, '[]'::json) AS sessions,
        COALESCE(ticket_summary.items, '[]'::json) AS ticket_types,
        CASE
          WHEN e.ai_recommendation IS NOT NULL THEN
            json_build_object(
              'recommendation', e.ai_recommendation,
              'warnings', COALESCE(e.ai_warnings, '[]'::jsonb)
            )
          ELSE NULL
        END as "aiReview"
      FROM events e
      JOIN organizers o ON o.id = e.organizer_id
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN event_categories c ON c.id = e.category_id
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
        SELECT
          (
            SELECT COALESCE(COUNT(DISTINCT o_fin.id) FILTER (WHERE o_fin.status = 'PAID'), 0)::int
            FROM orders o_fin
            WHERE o_fin.id IN (
              SELECT oi_fin.order_id
              FROM order_items oi_fin
              JOIN ticket_types tt_fin ON tt_fin.id = oi_fin.ticket_type_id
              JOIN event_sessions es_fin ON es_fin.id = tt_fin.event_session_id
              WHERE es_fin.event_id = e.id
            )
          ) AS paid_orders_count,
          (
            SELECT COALESCE(SUM(o_fin.total_amount) FILTER (WHERE o_fin.status = 'PAID'), 0)::numeric
            FROM orders o_fin
            WHERE o_fin.id IN (
              SELECT oi_fin.order_id
              FROM order_items oi_fin
              JOIN ticket_types tt_fin ON tt_fin.id = oi_fin.ticket_type_id
              JOIN event_sessions es_fin ON es_fin.id = tt_fin.event_session_id
              WHERE es_fin.event_id = e.id
            )
          ) AS total_paid_amount,
          (
            SELECT COALESCE(COUNT(DISTINCT t_fin.id) FILTER (WHERE t_fin.status IN ('VALID', 'USED', 'REFUND_REQUESTED')), 0)::int
            FROM tickets t_fin
            JOIN ticket_types tt_fin ON tt_fin.id = t_fin.ticket_type_id
            JOIN event_sessions es_fin ON es_fin.id = tt_fin.event_session_id
            WHERE es_fin.event_id = e.id
          ) AS issued_tickets_count
      ) fin_summary ON true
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
        SELECT json_agg(
          json_build_object(
            'id', sess.id,
            'session_name', sess.session_name,
            'start_time', sess.start_time,
            'end_time', sess.end_time,
            'status', sess.status,
            'venue_id', sess.venue_id,
            'seat_map_id', sess.seat_map_id,
            'venue', CASE
              WHEN v.id IS NOT NULL THEN json_build_object(
                'id', v.id,
                'name', v.name,
                'city', v.city,
                'district', v.district,
                'address_line', v.address_line
              )
              ELSE NULL
            END
          )
          ORDER BY sess.start_time ASC
        ) AS items
        FROM event_sessions sess
        LEFT JOIN venues v ON v.id = sess.venue_id AND v.deleted_at IS NULL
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
      ) ticket_summary ON true
      WHERE e.id = $1
        AND e.deleted_at IS NULL
      LIMIT 1
      `,
      [eventId],
    );
    return rows[0] ?? null;
  }

  async reviewEvent({ eventId, reviewedBy, status, reviewNote }) {
    const approvalStatus = status; // 'APPROVED' | 'REJECTED'

    // APPROVED → COMPLETED (đã duyệt, chờ Organizer tự publish)
    // REJECTED → HIDDEN
    const eventStatus = status === 'APPROVED' ? 'COMPLETED' : 'HIDDEN';

    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT id, status FROM events WHERE id = $1 AND deleted_at IS NULL FOR UPDATE LIMIT 1`,
        [eventId],
      );
      const locked = lockRes.rows[0];
      if (!locked) {
        await client.query('ROLLBACK');
        return null;
      }

      // Update the event with review status, reviewer, and review note
      const updateRes = await client.query(
        `
        UPDATE events
        SET approval_status = $2,
            status          = $3,
            approved_by     = $4,
            review_note     = $5,
            reviewed_at     = NOW(),
            updated_at      = NOW()
        WHERE id = $1
          AND deleted_at IS NULL
        RETURNING id, title, status, approval_status, organizer_id, start_time, end_time, review_note, reviewed_at
        `,
        [eventId, approvalStatus, eventStatus, reviewedBy, reviewNote || null],
      );

      await client.query('COMMIT');
      const updated = updateRes.rows[0] ?? null;
      if (updated) {
        await this._syncHumanDecisionToAiLog({
          eventId,
          approvalStatus: updated.approval_status || approvalStatus,
          reviewNote: reviewNote || null,
          reviewedBy: reviewedBy || null,
          reviewedAt: updated.reviewed_at || null,
        });
      }
      return updated;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async hideEvent({ eventId }) {
    const { rows } = await db.query(
      `
      UPDATE events
      SET status     = 'HIDDEN',
          updated_at = NOW()
      WHERE id = $1
        AND deleted_at IS NULL
      RETURNING id, title, status, approval_status, organizer_id
      `,
      [eventId],
    );
    return rows[0] ?? null;
  }

  async unhideEvent({ eventId }) {
    const { rows } = await db.query(
      `
      UPDATE events
      SET status     = 'COMPLETED',
          updated_at = NOW()
      WHERE id = $1
        AND deleted_at IS NULL
        AND status = 'HIDDEN'
        AND approval_status = 'APPROVED'
      RETURNING id, title, status, approval_status, organizer_id
      `,
      [eventId],
    );
    return rows[0] ?? null;
  }

  async getLatestAiReview(eventId) {
    const { rows } = await db.query(
      `
      SELECT
        id,
        id AS event_id,
        ai_recommendation AS recommendation,
        COALESCE(ai_warnings, '[]'::jsonb) AS warnings,
        ai_reviewed_at AS created_at
      FROM events
      WHERE id = $1
        AND ai_recommendation IS NOT NULL
      LIMIT 1
      `,
      [eventId],
    );
    return rows[0] ?? null;
  }

  async saveAiReview({ eventId, recommendation, warnings, logContext = null }) {
    const { rows } = await db.query(
      `
      UPDATE events
      SET ai_recommendation = $2,
          ai_warnings = $3,
          ai_reviewed_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
      RETURNING id, id AS event_id, ai_recommendation AS recommendation, ai_warnings AS warnings, ai_reviewed_at AS created_at
      `,
      [eventId, recommendation, JSON.stringify(warnings || [])],
    );
    const saved = rows[0] ?? null;
    if (saved) {
      await this._insertAiReviewLog({
        eventId,
        recommendation,
        warnings,
        logContext,
      });
    }
    return saved;
  }

  /**
   * Ghi nhận bản ghi FULL_REVIEW vào bảng event_ai_review_logs (non-blocking).
   */
  async _insertAiReviewLog({ eventId, recommendation, warnings, logContext }) {
    try {
      const parsedOutput = warnings && typeof warnings === 'object' ? warnings : {};
      const criteriaSnapshot = logContext?.criteriaSnapshot ?? parsedOutput.applied_criteria ?? [];
      const inputSnapshot = logContext?.inputSnapshot ?? {};
      const rawRisk = logContext?.riskScore ?? parsedOutput.risk_score;
      const rawQuality = logContext?.qualityScore ?? parsedOutput.quality_score;
      const riskScore = rawRisk !== undefined && rawRisk !== null && Number.isFinite(Number(rawRisk))
        ? Math.round(Number(rawRisk))
        : null;
      const qualityScore = rawQuality !== undefined && rawQuality !== null && Number.isFinite(Number(rawQuality))
        ? Math.round(Number(rawQuality))
        : null;

      await db.query(
        `
        INSERT INTO event_ai_review_logs (
          event_id,
          review_stage,
          model_name,
          criteria_snapshot,
          input_snapshot,
          raw_output,
          parsed_output,
          ai_recommendation,
          risk_score,
          quality_score
        )
        VALUES ($1::uuid, 'FULL_REVIEW', $2::varchar(100), $3::jsonb, $4::jsonb, $5::text, $6::jsonb, $7::varchar(30), $8::integer, $9::integer)
        `,
        [
          eventId,
          logContext?.modelName || null,
          JSON.stringify(criteriaSnapshot),
          JSON.stringify(inputSnapshot),
          logContext?.rawOutput ?? null,
          JSON.stringify(parsedOutput),
          recommendation || null,
          riskScore,
          qualityScore,
        ],
      );
    } catch (logErr) {
      logger.warn(`[EventsAdminRepository] Failed to insert event_ai_review_logs for event ${eventId}: ${logErr.message}`);
    }
  }

  /**
   * Đồng bộ quyết định duyệt tay/auto-review với bản ghi FULL_REVIEW mới nhất trong event_ai_review_logs (non-blocking).
   */
  async _syncHumanDecisionToAiLog({ eventId, approvalStatus, reviewNote, reviewedBy, reviewedAt }) {
    try {
      const normalizedDecision = String(approvalStatus || '').trim().toUpperCase();
      if (!['APPROVED', 'REJECTED'].includes(normalizedDecision)) {
        return;
      }

      await db.query(
        `
        WITH latest_log AS (
          SELECT id, ai_recommendation
          FROM event_ai_review_logs
          WHERE event_id = $1::uuid
            AND review_stage = 'FULL_REVIEW'
          ORDER BY created_at DESC
          LIMIT 1
        )
        UPDATE event_ai_review_logs AS logs
        SET human_decision    = $2::varchar(30),
            human_review_note = $3::text,
            reviewed_by       = $4::uuid,
            reviewed_at       = COALESCE($5::timestamptz, NOW()),
            human_override    = COALESCE(
              (latest_log.ai_recommendation = 'REJECT' AND $2::text = 'APPROVED')
              OR (latest_log.ai_recommendation = 'NEEDS_REVIEW' AND $2::text = 'APPROVED')
              OR (latest_log.ai_recommendation = 'APPROVE' AND $2::text = 'REJECTED'),
              false
            )
        FROM latest_log
        WHERE logs.id = latest_log.id
        `,
        [eventId, normalizedDecision, reviewNote || null, reviewedBy || null, reviewedAt || null],
      );
    } catch (logErr) {
      logger.warn(`[EventsAdminRepository] Failed to sync human decision to event_ai_review_logs for event ${eventId}: ${logErr.message}`);
    }
  }

  async findEventFullDetailForAi(eventId) {
    const { rows } = await db.query(
      `
      SELECT
        e.id,
        e.organizer_id,
        e.category_id,
        e.title,
        e.short_description,
        e.description,
        e.thumbnail_url,
        e.banner_url,
        e.format,
        e.visibility,
        e.tags,
        e.additional_terms,
        e.start_time,
        e.end_time,
        e.status,
        e.approval_status,
        e.refund_policy,
        COALESCE(e.refund_policy->'permit_files', '[]'::jsonb) AS permits,
        c.name AS category_name,
        c.slug AS category_slug,
        o.organization_name,
        o.description AS organizer_description,
        o.status AS organizer_status,
        (o.status = 'ACTIVE') AS is_verified,
        COALESCE(session_summary.items, '[]'::json) AS sessions,
        COALESCE(ticket_summary.items, '[]'::json) AS ticket_types
      FROM events e
      LEFT JOIN event_categories c ON c.id = e.category_id
      LEFT JOIN organizers o ON o.id = e.organizer_id
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', sess.id,
            'session_name', sess.session_name,
            'start_time', sess.start_time,
            'end_time', sess.end_time,
            'venue_id', sess.venue_id,
            'seat_map_id', sess.seat_map_id,
            'venue_name', v.name,
            'address', v.address_line,
            'ward', v.ward,
            'district', v.district,
            'city', v.city,
            'province', v.city
          )
          ORDER BY sess.start_time ASC
        ) AS items
        FROM event_sessions sess
        LEFT JOIN venues v ON v.id = sess.venue_id AND v.deleted_at IS NULL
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
      ) ticket_summary ON true
      WHERE e.id = $1
        AND e.deleted_at IS NULL
      LIMIT 1
      `,
      [eventId],
    );
    return rows[0] ?? null;
  }
}

module.exports = new EventsAdminRepository();
