const db = require('../../infrastructure/database/db.client');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');

class PromotionsRepository {
  constructor() {
    this.schemaReady = false;
  }

  async ensureSupportSchema(client = db) {
    if (this.schemaReady) return;
    await client.query('ALTER TABLE promo_codes ALTER COLUMN event_id DROP NOT NULL');
    await client.query('ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS event_ids UUID[] DEFAULT \'{}\'');
    await client.query('ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false');
    await client.query('ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now()');
    if (client === db) {
      this.schemaReady = true;
    }
  }

  _selectFields(linkedEventAlias = 'linked_event') {
    return `
      pc.*,
      COALESCE(cardinality(pc.event_ids), 0) AS event_count,
      COALESCE(pc.event_ids, ARRAY[]::uuid[]) AS event_ids,
      CASE
        WHEN pc.event_id IS NULL AND COALESCE(cardinality(pc.event_ids), 0) = 0 THEN true
        ELSE false
      END AS "applyToAllEvents",
      CASE
        WHEN pc.event_id IS NULL AND COALESCE(cardinality(pc.event_ids), 0) = 0 THEN NULL
        WHEN matched_events.event_names IS NOT NULL THEN matched_events.event_names
        ELSE ${linkedEventAlias}.title
      END AS event_name,
      (SELECT COUNT(*)::int FROM orders o WHERE o.promo_code_id = pc.id AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')) AS usage_count
    `;
  }

  _eventJoins(linkedEventAlias = 'linked_event') {
    return `
      LEFT JOIN events ${linkedEventAlias} ON pc.event_id = ${linkedEventAlias}.id
      LEFT JOIN LATERAL (
        SELECT string_agg(ev.title, ', ' ORDER BY ev.title ASC) AS event_names
        FROM events ev
        WHERE ev.id = ANY(pc.event_ids)
      ) matched_events ON true
    `;
  }

  _mapRow(row) {
    if (!row) return row;
    const eventIds = Array.isArray(row.event_ids)
      ? row.event_ids
      : row.event_id
        ? [row.event_id]
        : [];
    return {
      ...row,
      eventIds,
      applyToAllEvents: Boolean(row.applyToAllEvents),
      is_hidden: Boolean(row.is_hidden),
      maxDiscountAmount: row.max_discount,
      maximumDiscountAmount: row.max_discount,
    };
  }

  async findAllByOrganizer(organizerId, filters = {}) {
    await this.ensureSupportSchema();
    const params = [organizerId];
    let query = `
      SELECT
        ${this._selectFields()}
      FROM promo_codes pc
      ${this._eventJoins()}
      WHERE pc.organizer_id = $1
    `;

    if (filters.keyword) {
      params.push(`%${filters.keyword}%`);
      query += ` AND (pc.code ILIKE $${params.length} OR linked_event.title ILIKE $${params.length} OR matched_events.event_names ILIKE $${params.length})`;
    }

    if (filters.status && filters.status !== 'All Statuses') {
      const now = new Date();
      params.push(now);
      const nowIdx = `$${params.length}`;
      
      switch (filters.status) {
        case 'Active':
          query += ` AND pc.is_active = true AND pc.start_time <= ${nowIdx} AND pc.end_time >= ${nowIdx} AND (pc.usage_limit IS NULL OR pc.used_count < pc.usage_limit)`;
          break;
        case 'Scheduled':
          query += ` AND pc.is_active = true AND pc.start_time > ${nowIdx}`;
          break;
        case 'Expired':
          query += ` AND pc.is_active = true AND (pc.end_time < ${nowIdx} OR (pc.usage_limit IS NOT NULL AND pc.used_count >= pc.usage_limit))`;
          break;
        case 'Inactive':
          query += ` AND pc.is_active = false`;
          break;
      }
    }

    query += ' ORDER BY pc.created_at DESC, pc.start_time DESC NULLS LAST, pc.id DESC';

    const { rows } = await db.query(query, params);
    return rows.map((row) => this._mapRow(row));
  }

  async findById(id) {
    await this.ensureSupportSchema();
    const query = `
      SELECT
        ${this._selectFields()}
      FROM promo_codes pc
      ${this._eventJoins()}
      WHERE pc.id = $1
    `;
    const { rows } = await db.query(query, [id]);
    return this._mapRow(rows[0]);
  }

  _publicEventPromoBaseClause() {
    return `
      FROM events e
      JOIN promo_codes pc ON pc.organizer_id = e.organizer_id
      ${this._eventJoins('linked_event')}
      WHERE e.id = $1
        AND e.status = 'PUBLISHED'
        AND e.visibility = 'PUBLIC'
        AND e.approval_status = 'APPROVED'
        AND e.deleted_at IS NULL
        AND pc.is_active = true
        AND (
          pc.event_id = e.id
          OR e.id = ANY(pc.event_ids)
          OR (
            pc.event_id IS NULL
            AND COALESCE(cardinality(pc.event_ids), 0) = 0
          )
        )
    `;
  }

  async findAvailableForPublicEvent(eventId, userId = null) {
    await this.ensureSupportSchema();
    const params = [eventId];
    let userUsedFilter = '';
    if (userId) {
      params.push(userId);
      userUsedFilter = `
        AND NOT EXISTS (
          SELECT 1
          FROM orders o_user
          WHERE o_user.user_id = $${params.length}
            AND o_user.promo_code_id = pc.id
            AND o_user.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        )
      `;
    }
    const query = `
      SELECT
        ${this._selectFields('linked_event')}
      ${this._publicEventPromoBaseClause()}
        AND COALESCE(pc.is_hidden, false) = false
        AND pc.start_time IS NOT NULL
        AND pc.end_time IS NOT NULL
        AND pc.start_time <= now()
        AND pc.end_time >= now()
        AND (pc.usage_limit IS NULL OR COALESCE(pc.used_count, 0) < pc.usage_limit)
        ${userUsedFilter}
      ORDER BY pc.discount_value DESC, pc.end_time ASC
    `;
    const { rows } = await db.query(query, params);
    return rows.map((row) => this._mapRow(row));
  }

  async hasUserUsedPromo(promoId, userId, client = db) {
    if (!promoId || !userId) return false;
    const { rows } = await client.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM orders
        WHERE user_id = $1
          AND promo_code_id = $2
          AND status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
      ) AS used
      `,
      [userId, promoId],
    );
    return Boolean(rows[0]?.used);
  }

  async findByCodeForPublicEvent(eventId, code) {
    await this.ensureSupportSchema();
    const query = `
      SELECT
        ${this._selectFields('linked_event')}
      ${this._publicEventPromoBaseClause()}
        AND UPPER(pc.code) = UPPER($2)
      ORDER BY pc.start_time DESC
      LIMIT 1
    `;
    const { rows } = await db.query(query, [eventId, code]);
    return this._mapRow(rows[0]);
  }

  async create(data) {
    await this.ensureSupportSchema();
    const {
      organizer_id,
      event_id,
      eventIds = [],
      code,
      discount_type,
      discount_value,
      min_order_value,
      max_discount,
      usage_limit,
      start_time,
      end_time,
      is_active,
      is_hidden,
    } = data;

    const finalEventIds = Array.isArray(eventIds) && eventIds.length > 0
      ? eventIds
      : event_id
        ? [event_id]
        : [];

    const primaryEventId = finalEventIds.length === 1 ? finalEventIds[0] : (event_id || null);

    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      await this.ensureSupportSchema(client);

      const { rows } = await client.query(`
        INSERT INTO promo_codes (
          organizer_id, event_id, event_ids, code, discount_type, discount_value,
          min_order_value, max_discount, usage_limit, start_time, end_time, is_active, is_hidden
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING *
      `, [
        organizer_id,
        primaryEventId,
        finalEventIds,
        code,
        discount_type,
        discount_value,
        min_order_value || 0,
        max_discount,
        usage_limit,
        start_time,
        end_time,
        is_active !== undefined ? is_active : true,
        Boolean(is_hidden),
      ]);

      await client.query('COMMIT');
      return this.findById(rows[0].id);
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        throw new AppError('Promo code already exists', 400, ErrorCodes.INVALID_INPUT);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async update(id, data) {
    await this.ensureSupportSchema();
    const allowedColumns = [
      'event_id',
      'event_ids',
      'code',
      'discount_type',
      'discount_value',
      'min_order_value',
      'max_discount',
      'usage_limit',
      'start_time',
      'end_time',
      'is_active',
      'is_hidden',
    ];
    const fields = [];
    const params = [id];
    const hasEventIds = Object.prototype.hasOwnProperty.call(data, 'eventIds');
    const eventIds = data.eventIds || [];

    const updatePayload = { ...data };
    if (hasEventIds) {
      const finalEventIds = Array.isArray(eventIds) ? eventIds : [];
      updatePayload.event_ids = finalEventIds;
      updatePayload.event_id = finalEventIds.length === 1 ? finalEventIds[0] : null;
    }

    allowedColumns.forEach((key) => {
      if (updatePayload[key] !== undefined) {
        fields.push(`${key} = $${params.length + 1}`);
        params.push(updatePayload[key]);
      }
    });

    if (fields.length === 0) return this.findById(id);

    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      await this.ensureSupportSchema(client);

      const query = `
        UPDATE promo_codes
        SET ${fields.join(', ')}
        WHERE id = $1
        RETURNING *
      `;
      await client.query(query, params);

      await client.query('COMMIT');
      return this.findById(id);
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        throw new AppError('Promo code already exists', 400, ErrorCodes.INVALID_INPUT);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async softDelete(id) {
    await this.ensureSupportSchema();
    const query = `UPDATE promo_codes SET is_active = false WHERE id = $1 RETURNING *`;
    const { rows } = await db.query(query, [id]);
    return this._mapRow(rows[0]);
  }

  async delete(id) {
    await this.ensureSupportSchema();
    const query = `DELETE FROM promo_codes WHERE id = $1`;
    await db.query(query, [id]);
    return true;
  }

  async findEventsByIds(eventIds, organizerId) {
    if (!eventIds.length) return [];
    const { rows } = await db.query(
      `
      SELECT id, title, organizer_id, status, approval_status, visibility, display_state, sales_status, start_time, end_time
      FROM events
      WHERE id = ANY($1::uuid[])
        AND organizer_id = $2
        AND deleted_at IS NULL
      `,
      [eventIds, organizerId],
    );
    return rows;
  }

  async countEligibleEventsByOrganizer(organizerId) {
    const { rows } = await db.query(
      `
      SELECT COUNT(*)::int AS total
      FROM events
      WHERE organizer_id = $1
        AND deleted_at IS NULL
        AND status = 'PUBLISHED'
        AND approval_status = 'APPROVED'
        AND visibility = 'PUBLIC'
        AND (display_state IS NULL OR display_state = 'VISIBLE')
        AND (sales_status IS NULL OR sales_status NOT IN ('ENDED', 'CANCELLED'))
        AND (
          (end_time IS NULL AND start_time IS NULL)
          OR COALESCE(end_time, start_time + interval '4 hours') > NOW()
        )
      `,
      [organizerId],
    );
    return rows[0]?.total || 0;
  }
}

module.exports = new PromotionsRepository();
