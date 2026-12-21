const db = require('../../infrastructure/database/db.client');

class OrganizerEgressRepository {
  async findByOrganizerId(organizerId, client = db) {
    const { rows } = await client.query(
      `SELECT * FROM organizer_egress_gateways WHERE organizer_id = $1 LIMIT 1`,
      [organizerId]
    );
    return rows[0] || null;
  }

  async findByEgressIp(ip, client = db) {
    const { rows } = await client.query(
      `SELECT * FROM organizer_egress_gateways WHERE egress_ip = $1 ORDER BY created_at ASC LIMIT 1`,
      [ip]
    );
    return rows[0] || null;
  }

  async getAllAllocatedIps(client = db) {
    const { rows } = await client.query(
      `SELECT DISTINCT egress_ip FROM organizer_egress_gateways`
    );
    return new Set(rows.map((r) => r.egress_ip));
  }

  /**
   * Atomic upsert keyed by organizer_id (supports multiple organizers sharing one static egress_ip).
   */
  async upsertByOrganizerId(organizerId, data, client = db) {
    const {
      gateway_type = 'STATIC_PROXY',
      egress_ip,
      proxy_url = null,
      status = 'PENDING_WHITELIST',
      is_mock = false,
      last_verified_at = null,
      egress_mode = 'STATIC_PROXY',
      expected_egress_ip = null,
      last_verified_ip = null,
      payos_whitelist_status = 'UNKNOWN_UNTIL_PAYOS_CHECK',
      last_error_code = null,
      metadata = {},
    } = data;

    try {
      const { rows } = await client.query(
        `INSERT INTO organizer_egress_gateways (
          organizer_id,
          gateway_type,
          egress_ip,
          proxy_url,
          status,
          is_mock,
          last_verified_at,
          egress_mode,
          expected_egress_ip,
          last_verified_ip,
          payos_whitelist_status,
          last_error_code,
          metadata,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
        ON CONFLICT (organizer_id) DO UPDATE SET
          gateway_type = EXCLUDED.gateway_type,
          egress_ip = EXCLUDED.egress_ip,
          proxy_url = EXCLUDED.proxy_url,
          status = EXCLUDED.status,
          is_mock = EXCLUDED.is_mock,
          last_verified_at = COALESCE(EXCLUDED.last_verified_at, organizer_egress_gateways.last_verified_at),
          egress_mode = EXCLUDED.egress_mode,
          expected_egress_ip = EXCLUDED.expected_egress_ip,
          last_verified_ip = COALESCE(EXCLUDED.last_verified_ip, organizer_egress_gateways.last_verified_ip),
          payos_whitelist_status = COALESCE(EXCLUDED.payos_whitelist_status, organizer_egress_gateways.payos_whitelist_status),
          last_error_code = EXCLUDED.last_error_code,
          metadata = organizer_egress_gateways.metadata || EXCLUDED.metadata,
          updated_at = CURRENT_TIMESTAMP
        RETURNING *`,
        [
          organizerId,
          gateway_type,
          egress_ip,
          proxy_url,
          status,
          is_mock,
          last_verified_at,
          egress_mode,
          expected_egress_ip,
          last_verified_ip,
          payos_whitelist_status,
          last_error_code,
          JSON.stringify(metadata || {}),
        ]
      );
      return rows[0];
    } catch (err) {
      // Graceful fallback if migration 20261221 has not added diagnostic columns yet
      if (err?.code === '42703') {
        const { rows } = await client.query(
          `INSERT INTO organizer_egress_gateways (
            organizer_id,
            gateway_type,
            egress_ip,
            proxy_url,
            status,
            is_mock,
            last_verified_at,
            metadata,
            updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
          ON CONFLICT (organizer_id) DO UPDATE SET
            gateway_type = EXCLUDED.gateway_type,
            egress_ip = EXCLUDED.egress_ip,
            proxy_url = EXCLUDED.proxy_url,
            status = EXCLUDED.status,
            is_mock = EXCLUDED.is_mock,
            last_verified_at = COALESCE(EXCLUDED.last_verified_at, organizer_egress_gateways.last_verified_at),
            metadata = organizer_egress_gateways.metadata || EXCLUDED.metadata,
            updated_at = CURRENT_TIMESTAMP
          RETURNING *`,
          [
            organizerId,
            gateway_type,
            egress_ip,
            proxy_url,
            status,
            is_mock,
            last_verified_at,
            JSON.stringify(metadata || {}),
          ]
        );
        return rows[0];
      }
      throw err;
    }
  }

  async updatePayosWhitelistStatus(organizerId, whitelistStatus, lastErrorCode = null, client = db) {
    try {
      const { rows } = await client.query(
        `UPDATE organizer_egress_gateways
         SET payos_whitelist_status = $2,
             last_error_code = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE organizer_id = $1
         RETURNING *`,
        [organizerId, whitelistStatus, lastErrorCode]
      );
      return rows[0] || null;
    } catch (err) {
      if (err?.code === '42703') return null;
      throw err;
    }
  }

  async updateStatus(organizerId, status, lastVerifiedAt = null, client = db) {
    const { rows } = await client.query(
      `UPDATE organizer_egress_gateways
       SET status = $2,
           last_verified_at = COALESCE($3, last_verified_at),
           updated_at = CURRENT_TIMESTAMP
       WHERE organizer_id = $1
       RETURNING *`,
      [organizerId, status, lastVerifiedAt]
    );
    return rows[0] || null;
  }
}

module.exports = new OrganizerEgressRepository();
