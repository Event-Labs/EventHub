const WAITING_ROOM_CONSTANTS = {
  STATES: {
    WAITING: 'WAITING',
    ADMITTING: 'ADMITTING',
    ACTIVE: 'ACTIVE',
    RELEASED: 'RELEASED',
    EXPIRED: 'EXPIRED',
    SOLD_OUT: 'SOLD_OUT',
  },

  KEYS: {
    QUEUE: (eventId) => `queue:event:${eventId}`,
    ACTIVE: (eventId) => `active:event:${eventId}`,
    ACTIVE_EXPIRY: (eventId) => `active:expiry:${eventId}`,
    SESSION: (eventId, sessionId) => `session:event:${eventId}:${sessionId}`,
    USER_SESSION: (eventId, userId) => `queue:user:${eventId}:${userId}`,
    TOKEN: (tokenHash) => `booking:token:${tokenHash}`,
    META: (eventId) => `queue:meta:${eventId}`,
    ACTIVE_EVENTS_SET: 'queue:events:active',
    ADMISSION_LOCK: (eventId) => `lock:admission:${eventId}`,
    PUBSUB_CHANNEL: 'waiting-room:events',
    METRICS_RPS: (eventId, bucketSec) => `queue:rps:${eventId}:${bucketSec}`,
  },

  DEFAULTS: {
    MAX_ACTIVE: 100,
    SESSION_DURATION_SEC: 600, // 10 minutes max active slot
    LEASE_TTL_SEC: 120, // 2 minutes heartbeat lease window
    DISCONNECT_GRACE_SEC: 45, // 45s grace period for temporary network drops
    POLL_INTERVAL_MS: 7000, // 7s fallback polling (with jitter on client)
    ADMISSION_BATCH_SIZE: 10,
    NEAR_TURN_THRESHOLD: 5,
    SESSION_KEY_TTL_SEC: 86400, // 24 hours
  },

  AUTO_TRIGGER_DEFAULTS: {
    auto_enabled: false,
    rps_threshold: 50,
    utilization_threshold: 0.85,
    db_pool_pressure_threshold: 0.8,
    latency_ms_threshold: 1200,
    hysteresis_ratio: 0.7,
    min_active_seconds: 300,
    cooldown_seconds: 180,
    manual_override: null, // 'FORCE_ON' | 'FORCE_OFF' | null
  },
};

module.exports = WAITING_ROOM_CONSTANTS;
