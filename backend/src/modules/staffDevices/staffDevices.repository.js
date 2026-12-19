const db = require('../../infrastructure/database/db.client');
const { DEVICE_ONLINE_THRESHOLD_SEC } = require('../iot/iot.utils');

const SHARED_GATE_SCOPE_CONDITION = `
  d.status IN ('ACTIVE', 'DISABLED')
  AND e.deleted_at IS NULL
  AND (
    e.status = 'PUBLISHED'
    OR (e.status = 'COMPLETED' AND e.approval_status = 'APPROVED')
  )
  AND COALESCE(e.end_time, e.start_time) >= now()
  AND (
    (es.gate_id IS NOT NULL AND d.assigned_gate_id = es.gate_id)
    OR (
      NULLIF(TRIM(COALESCE(eg_staff.name, es.gate, '')), '') IS NOT NULL
      AND NULLIF(TRIM(COALESCE(eg_dev.name, d.assigned_gate, '')), '') IS NOT NULL
      AND LOWER(TRIM(COALESCE(eg_staff.name, es.gate, ''))) = LOWER(TRIM(COALESCE(eg_dev.name, d.assigned_gate, '')))
    )
  )
`;

const SAFE_STAFF_DEVICE_SELECT = `
  SELECT
    d.id,
    COALESCE(NULLIF(TRIM(d.name), ''), 'Thiết bị ESP32') AS name,
    d.hardware,
    d.status,
    d.assigned_event_id,
    d.assigned_gate_id,
    COALESCE(eg_dev.name, d.assigned_gate) AS assigned_gate,
    d.auto_confirm,
    d.config_version,
    d.firmware_version,
    d.last_ip,
    d.last_rssi,
    d.last_free_heap,
    d.last_uptime_sec,
    d.last_seen_at,
    d.created_at,
    d.updated_at,
    (d.status = 'ACTIVE' AND d.last_seen_at IS NOT NULL AND d.last_seen_at >= now() - ($1::int * interval '1 second')) AS is_online,
    e.title AS event_title,
    e.slug AS event_slug,
    e.status AS event_status,
    e.start_time AS event_start_time,
    e.end_time AS event_end_time,
    COALESCE(org.organization_name, ou.full_name) AS organizer_name,
    COALESCE(ticket_stats.checked_in_count, 0)::int AS checked_in_count
  FROM checkin_devices d
  JOIN events e ON e.id = d.assigned_event_id
  JOIN event_staffs es ON es.event_id = d.assigned_event_id AND es.staff_id = $2
  LEFT JOIN event_gates eg_staff ON eg_staff.id = es.gate_id
  LEFT JOIN event_gates eg_dev ON eg_dev.id = d.assigned_gate_id
  LEFT JOIN organizers org ON org.id = e.organizer_id
  LEFT JOIN users ou ON ou.id = org.user_id
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS checked_in_count
    FROM tickets t
    WHERE t.checked_in_device_id = d.id
  ) ticket_stats ON true
`;

class StaffDevicesRepository {
  async listAuthorizedDevices(staffId, { online = 'ALL', eventId = '', search = '' } = {}) {
    const params = [DEVICE_ONLINE_THRESHOLD_SEC, staffId];
    const conditions = [SHARED_GATE_SCOPE_CONDITION];

    if (eventId) {
      params.push(eventId);
      conditions.push(`d.assigned_event_id = $${params.length}`);
    }

    if (online === 'ONLINE') {
      conditions.push(
        `d.status = 'ACTIVE' AND d.last_seen_at IS NOT NULL AND d.last_seen_at >= now() - ($1::int * interval '1 second')`,
      );
    } else if (online === 'OFFLINE') {
      conditions.push(
        `(d.status != 'ACTIVE' OR d.last_seen_at IS NULL OR d.last_seen_at < now() - ($1::int * interval '1 second'))`,
      );
    }

    if (search) {
      params.push(`%${search}%`);
      conditions.push(
        `(COALESCE(d.name, '') ILIKE $${params.length} OR COALESCE(d.last_ip, '') ILIKE $${params.length} OR COALESCE(eg_dev.name, d.assigned_gate, '') ILIKE $${params.length} OR e.title ILIKE $${params.length})`,
      );
    }

    const { rows } = await db.query(
      `
      ${SAFE_STAFF_DEVICE_SELECT}
      WHERE ${conditions.join(' AND ')}
      ORDER BY
        CASE d.status WHEN 'ACTIVE' THEN 0 ELSE 1 END,
        d.last_seen_at DESC NULLS LAST,
        d.created_at DESC
      `,
      params,
    );

    return rows;
  }

  async getAuthorizedStats(staffId) {
    const { rows } = await db.query(
      `
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (
          WHERE d.status = 'ACTIVE'
            AND d.last_seen_at IS NOT NULL
            AND d.last_seen_at >= now() - ($1::int * interval '1 second')
        )::int AS online,
        COUNT(*) FILTER (WHERE d.status = 'ACTIVE' AND d.auto_confirm = true)::int AS auto_confirm_count,
        COUNT(*) FILTER (WHERE d.status = 'DISABLED')::int AS disabled
      FROM checkin_devices d
      JOIN events e ON e.id = d.assigned_event_id
      JOIN event_staffs es ON es.event_id = d.assigned_event_id AND es.staff_id = $2
      LEFT JOIN event_gates eg_staff ON eg_staff.id = es.gate_id
      LEFT JOIN event_gates eg_dev ON eg_dev.id = d.assigned_gate_id
      WHERE ${SHARED_GATE_SCOPE_CONDITION}
      `,
      [DEVICE_ONLINE_THRESHOLD_SEC, staffId],
    );
    return rows[0] || { total: 0, online: 0, auto_confirm_count: 0, disabled: 0 };
  }

  async findAuthorizedDeviceById(staffId, deviceId) {
    const { rows } = await db.query(
      `
      ${SAFE_STAFF_DEVICE_SELECT}
      WHERE ${SHARED_GATE_SCOPE_CONDITION}
        AND d.id = $3
      LIMIT 1
      `,
      [DEVICE_ONLINE_THRESHOLD_SEC, staffId, deviceId],
    );
    return rows[0] || null;
  }

  async deviceExists(deviceId) {
    const { rows } = await db.query(
      `SELECT id, status FROM checkin_devices WHERE id = $1 LIMIT 1`,
      [deviceId],
    );
    return rows[0] || null;
  }
}

module.exports = new StaffDevicesRepository();

