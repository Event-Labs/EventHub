const crypto = require('crypto');
const EventEmitter = require('events');
const redisClient = require('../../infrastructure/redis/redis.client');
const {
  client: redis,
  isQuotaOrConnectionError,
  reportRedisError,
} = redisClient;
const db = require('../../infrastructure/database/db.client');
const logger = require('../../core/logger');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const captchaService = require('../../core/security/captcha.service');
const { logSecurityEvent, SecurityActions } = require('../../core/security/securityLogger');
const { getAverageAppLatencyMs } = require('../../middlewares/appLatency.middleware');
const WAITING_ROOM_CONSTANTS = { ...require('./waitingRoom.constants') };
const LUA_SCRIPTS = require('./waitingRoom.lua');

const { STATES, KEYS, DEFAULTS, AUTO_TRIGGER_DEFAULTS } = WAITING_ROOM_CONSTANTS;

class WaitingRoomService {
  constructor() {
    this.sseClients = new Map(); // Map<eventId, Map<sessionId, { res, userId, connectedAt }>>
    this.localBus = new EventEmitter();
    this.pubsubSubscriber = null;
    this.pubsubInitialized = false;
    this.pubsubInitPromise = null;
    this.localBusAttached = false;
    this.worker = null;
    this.configCache = new Map(); // Map<eventId, { config, expiresAt }>
    this.configCacheTtlMs = process.env.NODE_ENV === 'test' ? 0 : 10000;
    this.trafficBuckets = new Map(); // Map<eventId, Map<bucketSec, count>>
    this.lastAutoEvalAt = new Map(); // Map<eventId, timestampMs>
    this.autoTriggerTimestamps = new Map(); // Map<eventId, { lastTriggeredAt, lastDisabledAt }>
  }

  registerWorker(worker) {
    this.worker = worker;
  }

  invalidateConfigCache(eventId = null) {
    if (eventId !== null && eventId !== undefined) {
      this.configCache.delete(String(eventId));
    } else {
      this.configCache.clear();
    }
  }

  _handlePubSubMessage(rawMsg) {
    try {
      const msg = typeof rawMsg === 'string' ? JSON.parse(rawMsg) : rawMsg;
      if (!msg || !msg.eventId || !msg.eventName) return;
      this._deliverLocalSSE(msg.eventId, msg.sessionId || null, msg.eventName, msg.data);
    } catch (err) {
      logger.warn(`[WaitingRoomPubSub] Failed to parse message: ${err.message}`);
    }
  }

  _ensureLocalBus() {
    if (this.localBusAttached) return;
    this.localBusAttached = true;
    this.localBus.on(KEYS.PUBSUB_CHANNEL, (rawMsg) => this._handlePubSubMessage(rawMsg));
  }

  /**
   * Compute SHA-256 hash of a token (only hash is ever persisted in Redis)
   */
  hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  /**
   * Initialize Redis Pub/Sub subscriber for cross-instance SSE synchronization (lazy, quota-safe)
   */
  async initPubSub() {
    this._ensureLocalBus();

    if (this.pubsubSubscriber) return;
    if (this.pubsubInitPromise) return this.pubsubInitPromise;

    this.pubsubInitialized = true;

    const status = redisClient.getRedisStatus();
    if (!redis.isOpen || status.mode === 'in-memory-fallback' || status.quotaExceeded || typeof redis.duplicate !== 'function') {
      return;
    }

    this.pubsubInitPromise = (async () => {
      let sub = null;
      let quotaWarned = false;
      try {
        sub = await Promise.resolve(redis.duplicate());
        if (typeof sub?.on === 'function') {
          sub.on('error', (err) => {
            if (isQuotaOrConnectionError(err)) {
              reportRedisError(err);
              if (!quotaWarned) {
                quotaWarned = true;
                logger.warn(`[WaitingRoomPubSub] Subscriber error (switching to local bus): ${err.message}`);
              }
              if (this.pubsubSubscriber === sub) {
                this.pubsubSubscriber = null;
              }
              if (typeof sub.disconnect === 'function') {
                Promise.resolve(sub.disconnect()).catch(() => {});
              }
              return;
            }
            logger.warn(`[WaitingRoomPubSub] Subscriber error: ${err.message}`);
          });
        }

        await sub.connect();
        await sub.subscribe(KEYS.PUBSUB_CHANNEL, (message) => {
          this._handlePubSubMessage(message);
        });
        if (quotaWarned || redisClient.getRedisStatus().quotaExceeded) {
          this.pubsubSubscriber = null;
          if (typeof sub.disconnect === 'function') {
            Promise.resolve(sub.disconnect()).catch(() => {});
          }
          return;
        }
        this.pubsubSubscriber = sub;
        logger.info('[WaitingRoomPubSub] Subscribed to Redis Pub/Sub channel for multi-instance SSE sync.');
      } catch (err) {
        reportRedisError(err);
        if (sub && typeof sub.disconnect === 'function') {
          Promise.resolve(sub.disconnect()).catch(() => {});
        }
        this.pubsubSubscriber = null;
        logger.warn(`[WaitingRoomPubSub] Redis Pub/Sub unavailable, using local bus fallback: ${err.message}`);
      } finally {
        this.pubsubInitPromise = null;
      }
    })();

    return this.pubsubInitPromise;
  }

  async closePubSub() {
    if (this.pubsubSubscriber) {
      const sub = this.pubsubSubscriber;
      this.pubsubSubscriber = null;
      try {
        if (typeof sub.unsubscribe === 'function') {
          await sub.unsubscribe(KEYS.PUBSUB_CHANNEL);
        }
        if (typeof sub.quit === 'function') {
          await sub.quit();
        } else if (typeof sub.disconnect === 'function') {
          await sub.disconnect();
        }
      } catch (_) {
        if (typeof sub.disconnect === 'function') {
          Promise.resolve(sub.disconnect()).catch(() => {});
        }
      }
    }
    this.pubsubInitialized = false;
    this.pubsubInitPromise = null;
  }

  /**
   * Publish SSE event across all backend instances via Redis Pub/Sub
   */
  async publishSSE(eventId, sessionId, eventName, data) {
    this._ensureLocalBus();
    const payload = JSON.stringify({ eventId, sessionId, eventName, data });
    const status = redisClient.getRedisStatus();
    if (redis.isOpen && status.mode !== 'in-memory-fallback' && !status.quotaExceeded && typeof redis.publish === 'function') {
      try {
        await redis.publish(KEYS.PUBSUB_CHANNEL, payload);
        return;
      } catch (err) {
        reportRedisError(err);
        logger.warn(`[WaitingRoomPubSub] Redis publish failed, falling back to local bus: ${err.message}`);
      }
    }
    this.localBus.emit(KEYS.PUBSUB_CHANNEL, payload);
  }

  /**
   * Deliver SSE event to locally connected clients on this backend instance
   */
  _deliverLocalSSE(eventId, sessionId, eventName, data) {
    const eventClients = this.sseClients.get(String(eventId));
    if (!eventClients) return;

    const frame = `id: ${Date.now()}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;

    if (sessionId) {
      const entry = eventClients.get(String(sessionId));
      if (entry?.res && !entry.res.writableEnded) {
        entry.res.write(frame);
      } else if (entry) {
        eventClients.delete(String(sessionId));
      }
    } else {
      for (const [sid, entry] of eventClients.entries()) {
        if (entry?.res && !entry.res.writableEnded) {
          entry.res.write(frame);
        } else {
          eventClients.delete(sid);
        }
      }
    }
  }

  /**
   * Backward-compatible wrapper used by AdmissionWorker and tests
   */
  broadcastSSE(eventId, sessionId, eventName, data) {
    this.publishSSE(eventId, sessionId, eventName, data).catch((err) => {
      logger.warn(`[WaitingRoom] broadcastSSE error: ${err.message}`);
    });
  }

  /**
   * Issue a new booking token and store ONLY its SHA-256 hash in Redis.
   */
  async issueBookingToken({ eventId, sessionId, userId, maxExpiresAtMs, leaseExpiresAtMs, previousTokenHash = null }) {
    if (previousTokenHash) {
      await redis.del(KEYS.TOKEN(previousTokenHash)).catch(() => {});
    }

    const bookingToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(bookingToken);
    const nowMs = Date.now();
    const ttlSeconds = Math.max(1, Math.ceil((leaseExpiresAtMs - nowMs) / 1000));

    const tokenPayload = {
      session_id: sessionId,
      event_id: String(eventId),
      user_id: userId ? String(userId) : null,
      max_expires_at_ms: maxExpiresAtMs,
      lease_expires_at_ms: leaseExpiresAtMs,
      expires_at_ms: maxExpiresAtMs,
      issued_at_ms: nowMs,
    };

    await redis.set(KEYS.TOKEN(tokenHash), JSON.stringify(tokenPayload), {
      EX: ttlSeconds,
    });

    return { bookingToken, tokenHash };
  }

  /**
   * Get Event details and Waiting Room configuration
   * Uses in-memory cache when idle so disabled events cost 0 Redis commands.
   */
  async getEventConfig(eventId) {
    if (!eventId) {
      throw new AppError('Event ID is required', 400);
    }

    const eventKey = String(eventId);
    if (this.configCacheTtlMs > 0) {
      const cachedEntry = this.configCache.get(eventKey);
      if (cachedEntry && Date.now() < cachedEntry.expiresAt) {
        return cachedEntry.config;
      }
    }

    const metaKey = KEYS.META(eventId);
    const shouldCheckRedis =
      redis.isOpen &&
      (process.env.NODE_ENV === 'test' ||
        this.worker?.hasActiveEvent?.(eventKey) ||
        this.worker?.isRunning);

    if (shouldCheckRedis) {
      const cached = await redis.hGetAll(metaKey);
      if (cached && cached.initialized === '1') {
        let autoTrigger = { ...AUTO_TRIGGER_DEFAULTS };
        if (cached.auto_trigger) {
          try {
            autoTrigger = { ...AUTO_TRIGGER_DEFAULTS, ...JSON.parse(cached.auto_trigger) };
          } catch (_) {}
        }
        const configFromRedis = {
          enabled: cached.enabled === '1' || cached.enabled === 'true',
          max_active: parseInt(cached.max_active || DEFAULTS.MAX_ACTIVE, 10),
          session_duration_seconds: parseInt(cached.session_duration_seconds || DEFAULTS.SESSION_DURATION_SEC, 10),
          lease_ttl_seconds: parseInt(cached.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC, 10),
          disconnect_grace_seconds: parseInt(cached.disconnect_grace_seconds || DEFAULTS.DISCONNECT_GRACE_SEC, 10),
          poll_interval_ms: parseInt(cached.poll_interval_ms || DEFAULTS.POLL_INTERVAL_MS, 10),
          admission_batch_size: parseInt(cached.admission_batch_size || DEFAULTS.ADMISSION_BATCH_SIZE, 10),
          is_paused: cached.is_paused === '1' || cached.is_paused === 'true',
          sold_out: cached.sold_out === '1' || cached.sold_out === 'true',
          title: cached.title || '',
          banner_url: cached.banner_url || '',
          thumbnail_url: cached.thumbnail_url || '',
          auto_trigger: autoTrigger,
        };
        if (this.configCacheTtlMs > 0) {
          this.configCache.set(eventKey, {
            config: configFromRedis,
            expiresAt: Date.now() + this.configCacheTtlMs,
          });
        }
        return configFromRedis;
      }
    }

    // Fallback to PostgreSQL
    const res = await db.query(
      `SELECT id, title, slug, banner_url, thumbnail_url, status, sales_status, waiting_room_config, start_time, end_time
       FROM events
       WHERE id = $1 AND deleted_at IS NULL
       LIMIT 1`,
      [eventId]
    );

    if (res.rows.length === 0) {
      throw new AppError('Sự kiện không tồn tại', 404);
    }

    const event = res.rows[0];
    const cfg = event.waiting_room_config || {};
    const autoTrigger = {
      ...AUTO_TRIGGER_DEFAULTS,
      ...(cfg.auto_trigger && typeof cfg.auto_trigger === 'object' ? cfg.auto_trigger : {}),
    };

    const resolvedConfig = {
      enabled: Boolean(cfg.enabled),
      max_active: Number(cfg.max_active) || DEFAULTS.MAX_ACTIVE,
      session_duration_seconds: Number(cfg.session_duration_seconds) || DEFAULTS.SESSION_DURATION_SEC,
      lease_ttl_seconds: Number(cfg.lease_ttl_seconds) || DEFAULTS.LEASE_TTL_SEC,
      disconnect_grace_seconds: Number(cfg.disconnect_grace_seconds) || DEFAULTS.DISCONNECT_GRACE_SEC,
      poll_interval_ms: Number(cfg.poll_interval_ms) || DEFAULTS.POLL_INTERVAL_MS,
      admission_batch_size: Number(cfg.admission_batch_size) || DEFAULTS.ADMISSION_BATCH_SIZE,
      is_paused: Boolean(cfg.is_paused),
      sold_out: Boolean(cfg.sold_out || event.sales_status === 'SOLD_OUT'),
      title: event.title,
      banner_url: event.banner_url,
      thumbnail_url: event.thumbnail_url,
      status: event.status,
      sales_status: event.sales_status,
      start_time: event.start_time,
      end_time: event.end_time,
      auto_trigger: autoTrigger,
    };

    if (this.configCacheTtlMs > 0) {
      this.configCache.set(eventKey, {
        config: resolvedConfig,
        expiresAt: Date.now() + this.configCacheTtlMs,
      });
    }

    // Only sync to Redis & wake AdmissionWorker when Waiting Room is actually enabled
    if (resolvedConfig.enabled) {
      if (redis.isOpen) {
        await redis.hSet(metaKey, {
          initialized: '1',
          enabled: '1',
          max_active: String(resolvedConfig.max_active),
          session_duration_seconds: String(resolvedConfig.session_duration_seconds),
          lease_ttl_seconds: String(resolvedConfig.lease_ttl_seconds),
          disconnect_grace_seconds: String(resolvedConfig.disconnect_grace_seconds),
          poll_interval_ms: String(resolvedConfig.poll_interval_ms),
          admission_batch_size: String(resolvedConfig.admission_batch_size),
          is_paused: resolvedConfig.is_paused ? '1' : '0',
          sold_out: resolvedConfig.sold_out ? '1' : '0',
          title: resolvedConfig.title || '',
          banner_url: resolvedConfig.banner_url || '',
          thumbnail_url: resolvedConfig.thumbnail_url || '',
          auto_trigger: JSON.stringify(autoTrigger),
        });
        await redis.sAdd(KEYS.ACTIVE_EVENTS_SET, eventKey);
      }
      this.worker?.ensureEventActive?.(eventKey);
    }

    return resolvedConfig;
  }

  /**
   * Record lightweight per-event request rate in RAM (0 Redis commands)
   */
  async recordEventTraffic(eventId) {
    if (!eventId) return;
    const key = String(eventId);
    const bucket = Math.floor(Date.now() / 1000);
    let eventBuckets = this.trafficBuckets.get(key);
    if (!eventBuckets) {
      eventBuckets = new Map();
      this.trafficBuckets.set(key, eventBuckets);
    }
    eventBuckets.set(bucket, (eventBuckets.get(bucket) || 0) + 1);

    const cutoff = bucket - 5;
    for (const b of eventBuckets.keys()) {
      if (b < cutoff) {
        eventBuckets.delete(b);
      }
    }
  }

  /**
   * Compute 5-second sliding window RPS from in-memory traffic buckets
   */
  getRecentEventRps(eventId) {
    if (!eventId) return 0;
    const key = String(eventId);
    const eventBuckets = this.trafficBuckets.get(key);
    if (!eventBuckets || eventBuckets.size === 0) return 0;

    const nowSec = Math.floor(Date.now() / 1000);
    const cutoff = nowSec - 4;
    let total = 0;

    for (const [b, count] of eventBuckets.entries()) {
      if (b < cutoff) {
        eventBuckets.delete(b);
      } else {
        total += count;
      }
    }

    if (eventBuckets.size === 0) {
      this.trafficBuckets.delete(key);
    }

    return total / 5;
  }

  /**
   * Collect local system metrics (RAM RPS, DB pool pressure, average latency) with 0 Redis commands
   */
  collectSystemMetrics(eventId) {
    const rps = this.getRecentEventRps(eventId);
    const pool = db.pool || {};
    const totalPool = pool.totalCount || 0;
    const waitingPool = pool.waitingCount || 0;
    const maxPool = pool.options?.max || 20;
    const dbPoolPressure = Math.min(1, (waitingPool + totalPool) / Math.max(1, maxPool));
    const apiLatencyMs = Number(getAverageAppLatencyMs() || 0);
    return { rps, dbPoolPressure, apiLatencyMs };
  }

  /**
   * Event-driven Auto-Trigger evaluation when a booking request arrives while Waiting Room is disabled
   */
  async maybeEvaluateAutoTriggerOnRequest(eventId, config) {
    if (!config?.auto_trigger?.auto_enabled) {
      return { changed: false, enabled: Boolean(config?.enabled) };
    }

    const key = String(eventId);
    const auto = config.auto_trigger;
    const metrics = this.collectSystemMetrics(key);
    const thresholdHit =
      auto.manual_override === 'FORCE_ON' ||
      metrics.rps >= auto.rps_threshold ||
      metrics.dbPoolPressure >= auto.db_pool_pressure_threshold ||
      metrics.apiLatencyMs >= auto.latency_ms_threshold;

    const nowMs = Date.now();
    const lastEval = this.lastAutoEvalAt.get(key) || 0;
    if (!thresholdHit && nowMs - lastEval < 5000) {
      return { changed: false, enabled: Boolean(config.enabled) };
    }

    this.lastAutoEvalAt.set(key, nowMs);
    return this.evaluateAutoTrigger(key, metrics);
  }

  /**
   * Compute initial lease expiration (capped at max_expires_at_ms)
   */
  _computeLeaseExpiry(nowMs, config, maxExpiresAtMs) {
    const leaseWindowMs =
      ((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) +
        (config.disconnect_grace_seconds || DEFAULTS.DISCONNECT_GRACE_SEC)) *
      1000;
    return Math.min(nowMs + leaseWindowMs, maxExpiresAtMs);
  }

  /**
   * Handle expired active sessions returned by Lua scripts:
   * - Mark session EXPIRED
   * - Revoke booking token hash
   * - Clean up user->session mapping
   * - Release abandoned PostgreSQL ticket holds (if no PENDING checkout order exists)
   */
  async handleExpiredActiveSessions(eventId, expiredSessionIds = []) {
    if (!Array.isArray(expiredSessionIds) || expiredSessionIds.length === 0) return;

    for (const sid of expiredSessionIds) {
      if (!sid) continue;
      try {
        const sessionKey = KEYS.SESSION(eventId, sid);
        const rawSession = await redis.get(sessionKey);
        if (!rawSession) continue;

        const session = JSON.parse(rawSession);
        if (session.booking_token_hash) {
          await redis.del(KEYS.TOKEN(session.booking_token_hash)).catch(() => {});
        }
        if (session.user_id) {
          const userSessionKey = KEYS.USER_SESSION(eventId, session.user_id);
          const mappedSid = await redis.get(userSessionKey);
          if (mappedSid === sid) {
            await redis.del(userSessionKey).catch(() => {});
          }
        }

        if (session.state !== STATES.RELEASED && session.state !== STATES.EXPIRED) {
          session.state = STATES.EXPIRED;
          session.expired_reason = 'LEASE_TIMEOUT';
          session.expired_at = new Date().toISOString();
          await redis.set(sessionKey, JSON.stringify(session), { EX: 3600 });

          await this.publishSSE(eventId, sid, 'EXPIRED', {
            status: STATES.EXPIRED,
            session_id: sid,
            reason: 'LEASE_TIMEOUT',
          });
        }

        // Check PostgreSQL for abandoned ticket holds (no order_id yet)
        if (session.user_id) {
          await this.cleanupAbandonedUserHolds(eventId, session.user_id).catch((err) => {
            logger.warn(`[WaitingRoom] Failed to cleanup abandoned holds for user ${session.user_id}: ${err.message}`);
          });
        }
      } catch (err) {
        logger.warn(`[WaitingRoom] Error cleaning expired session ${sid}: ${err.message}`);
      }
    }
  }

  /**
   * Release abandoned PostgreSQL holds when Active Lease expires BEFORE checkout.
   * If user already has a PENDING order (in checkout/payment), keep it until PostgreSQL expired_at.
   */
  async cleanupAbandonedUserHolds(eventId, userId) {
    if (!eventId || !userId) return { released: 0 };
    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      // Check if user has an active PENDING order for this event
      const pendingOrderRes = await client.query(
        `SELECT o.id
         FROM orders o
         WHERE o.user_id = $1
           AND o.event_id = $2
           AND o.status = 'PENDING'
           AND (o.expired_at IS NULL OR o.expired_at > NOW())
         LIMIT 1`,
        [userId, eventId]
      );

      if (pendingOrderRes.rows.length > 0) {
        // User is already in checkout/payment -> do NOT prematurely release their order hold
        await client.query('COMMIT');
        return { released: 0, reason: 'CHECKOUT_IN_PROGRESS' };
      }

      const expiredHoldsRes = await client.query(
        `WITH abandoned_holds AS (
           UPDATE ticket_holds
           SET status = 'EXPIRED', updated_at = NOW()
           WHERE user_id = $1
             AND event_id = $2
             AND status = 'ACTIVE'
             AND order_id IS NULL
           RETURNING id, session_seat_id
         ),
         freed_seats AS (
           UPDATE session_seats ss
           SET status = 'AVAILABLE',
               held_by = NULL,
               held_until = NULL,
               order_id = NULL
           WHERE ss.id IN (SELECT session_seat_id FROM abandoned_holds WHERE session_seat_id IS NOT NULL)
             AND ss.status = 'HELD'
             AND ss.order_id IS NULL
           RETURNING ss.id
         )
         SELECT id FROM abandoned_holds`,
        [userId, eventId]
      );

      await client.query(
        `UPDATE ticket_hold_sessions
         SET status = 'EXPIRED', updated_at = NOW()
         WHERE user_id = $1
           AND event_id = $2
           AND status = 'ACTIVE'
           AND order_id IS NULL`,
        [userId, eventId]
      );

      await client.query('COMMIT');
      return { released: expiredHoldsRes.rows.length };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Join Waiting Room or get immediate Admission
   */
  async joinQueue({ eventId, userId, existingSessionId, ip, userAgent, captchaToken = null, deviceId = null }) {
    const config = await this.getEventConfig(eventId);

    if (!config.enabled) {
      return {
        enabled: false,
        status: 'DIRECT_ACCESS',
        message: 'Virtual Waiting Room is disabled for this event.',
      };
    }

    this.worker?.ensureEventActive?.(eventId);

    if (config.sold_out) {
      return {
        enabled: true,
        status: STATES.SOLD_OUT,
        message: 'Sự kiện đã bán hết vé.',
        event: {
          title: config.title,
          banner_url: config.banner_url,
          thumbnail_url: config.thumbnail_url,
        },
      };
    }

    if (config.is_paused) {
      return {
        enabled: true,
        status: 'PAUSED',
        message: 'Phòng chờ tạm thời tạm dừng nhận lượt mới. Vui lòng thử lại sau giây lát.',
      };
    }

    if (!redis.isOpen) {
      logger.error('[WaitingRoom] Redis is down during joinQueue. Failing closed for safety.');
      throw new AppError('Hệ thống phòng chờ đang bận, vui lòng thử lại sau ít phút.', 503);
    }

    // Guest users (unauthenticated) MUST pass Cloudflare Turnstile verification before creating a queue entry
    if (!userId && !existingSessionId) {
      const captchaRes = await captchaService.verifyTurnstileToken(captchaToken, ip, {
        expectedAction: 'waiting_room_join',
      });
      if (!captchaRes.success) {
        throw new AppError(
          'Vui lòng xác thực bảo mật (CAPTCHA) trước khi tham gia phòng chờ.',
          403,
          ErrorCodes.CAPTCHA_REQUIRED || 'CAPTCHA_REQUIRED',
          {
            requireCaptcha: true,
            reason: captchaRes.reason || 'CAPTCHA_VERIFICATION_FAILED',
            turnstileSiteKey: captchaService.getPublicConfig().siteKey,
          }
        );
      }
    }

    const nowMs = Date.now();
    const maxDurationMs = config.session_duration_seconds * 1000;

    // 1. Deduplicate per authenticated user per event (prevent multiple queue entries / slots)
    let candidateSessionId = existingSessionId || null;
    if (userId) {
      const mappedSid = await redis.get(KEYS.USER_SESSION(eventId, userId));
      if (mappedSid) {
        candidateSessionId = mappedSid;
      }
    }

    // 2. Session Recovery
    if (candidateSessionId) {
      const sessionKey = KEYS.SESSION(eventId, candidateSessionId);
      const rawSession = await redis.get(sessionKey);
      if (rawSession) {
        try {
          const session = JSON.parse(rawSession);
          // Ownership check: never let one user recover another user's session
          if (session.user_id && userId && String(session.user_id) !== String(userId)) {
            candidateSessionId = null;
          } else if (session.user_id && !userId) {
            candidateSessionId = null;
          } else if (session.state === STATES.ACTIVE) {
            const maxExp = Number(session.max_expires_at_ms || session.expires_at_ms || 0);
            const activeLeaseRaw = await redis.hGet(KEYS.ACTIVE(eventId), candidateSessionId);
            const leaseExp = activeLeaseRaw ? Number(activeLeaseRaw) : 0;

            if (maxExp > nowMs && leaseExp > nowMs) {
              // Renew lease on explicit recovery and rotate token (hash-only in Redis)
              const newLeaseExp = this._computeLeaseExpiry(nowMs, config, maxExp);
              await redis.eval(LUA_SCRIPTS.RENEW_LEASE, {
                keys: [KEYS.ACTIVE(eventId), KEYS.ACTIVE_EXPIRY(eventId)],
                arguments: [candidateSessionId, String(nowMs), String(newLeaseExp)],
              });

              const { bookingToken, tokenHash } = await this.issueBookingToken({
                eventId,
                sessionId: candidateSessionId,
                userId: session.user_id || userId || null,
                maxExpiresAtMs: maxExp,
                leaseExpiresAtMs: newLeaseExp,
                previousTokenHash: session.booking_token_hash,
              });

              session.booking_token_hash = tokenHash;
              session.token_claimed = true;
              session.lease_expires_at_ms = newLeaseExp;
              session.last_heartbeat_at = new Date(nowMs).toISOString();
              await redis.set(sessionKey, JSON.stringify(session), { EX: DEFAULTS.SESSION_KEY_TTL_SEC });

              return {
                enabled: true,
                status: STATES.ACTIVE,
                session_id: candidateSessionId,
                booking_token: bookingToken,
                expires_at: new Date(maxExp).toISOString(),
                lease_expires_at: new Date(newLeaseExp).toISOString(),
                remaining_seconds: Math.max(0, Math.floor((maxExp - nowMs) / 1000)),
                heartbeat_interval_ms: Math.floor((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) * 500),
                event: {
                  title: config.title,
                  banner_url: config.banner_url,
                  thumbnail_url: config.thumbnail_url,
                },
              };
            }
          } else if (session.state === STATES.WAITING) {
            const rank = await redis.zRank(KEYS.QUEUE(eventId), candidateSessionId);
            if (rank !== null && rank !== undefined) {
              const totalWaiting = await redis.zCard(KEYS.QUEUE(eventId));
              return {
                enabled: true,
                status: STATES.WAITING,
                session_id: candidateSessionId,
                position: rank,
                total_waiting: totalWaiting,
                is_near_turn: rank < DEFAULTS.NEAR_TURN_THRESHOLD,
                poll_interval_ms: config.poll_interval_ms,
                estimated_wait_seconds: Math.ceil((rank + 1) * 3),
                event: {
                  title: config.title,
                  banner_url: config.banner_url,
                  thumbnail_url: config.thumbnail_url,
                },
              };
            }
          }
        } catch (e) {
          logger.warn(`[WaitingRoom] Corrupted session JSON for ${candidateSessionId}`, e);
        }
      }
    }

    // 3. Create a new backend-generated Session ID
    const sessionId = crypto.randomUUID();
    const sessionKey = KEYS.SESSION(eventId, sessionId);
    const initialMaxExp = nowMs + maxDurationMs;
    const initialLeaseDurationMs =
      this._computeLeaseExpiry(nowMs, config, initialMaxExp) - nowMs;

    // 4. Execute atomic join or admit script
    const result = await redis.eval(LUA_SCRIPTS.JOIN_OR_ADMIT, {
      keys: [
        KEYS.QUEUE(eventId),
        KEYS.ACTIVE(eventId),
        KEYS.ACTIVE_EXPIRY(eventId),
        KEYS.META(eventId),
      ],
      arguments: [
        sessionId,
        String(nowMs),
        String(config.max_active),
        String(initialLeaseDurationMs),
      ],
    });

    const [status, position, activeCount, queueLength, leaseExpiresAtMs, expiredSids] = result;

    if (Array.isArray(expiredSids) && expiredSids.length > 0) {
      this.handleExpiredActiveSessions(eventId, expiredSids).catch(() => {});
    }

    if (userId && (status === 'ADMITTED' || status === 'QUEUED')) {
      await redis.set(KEYS.USER_SESSION(eventId, userId), sessionId, {
        EX: DEFAULTS.SESSION_KEY_TTL_SEC,
      });
    }

    if (status === 'ADMITTED') {
      const leaseExpMs = Number(leaseExpiresAtMs);
      const maxExpMs = nowMs + maxDurationMs;

      const { bookingToken, tokenHash } = await this.issueBookingToken({
        eventId,
        sessionId,
        userId: userId || null,
        maxExpiresAtMs: maxExpMs,
        leaseExpiresAtMs: leaseExpMs,
      });

      const sessionData = {
        session_id: sessionId,
        event_id: String(eventId),
        user_id: userId ? String(userId) : null,
        state: STATES.ACTIVE,
        booking_token_hash: tokenHash,
        token_claimed: true,
        joined_at: new Date(nowMs).toISOString(),
        admitted_at: new Date(nowMs).toISOString(),
        last_heartbeat_at: new Date(nowMs).toISOString(),
        max_expires_at_ms: maxExpMs,
        lease_expires_at_ms: leaseExpMs,
        expires_at_ms: maxExpMs,
        expires_at: new Date(maxExpMs).toISOString(),
        ip: ip || null,
        device_id_hint: deviceId || null,
      };
      await redis.set(sessionKey, JSON.stringify(sessionData), {
        EX: DEFAULTS.SESSION_KEY_TTL_SEC,
      });

      return {
        enabled: true,
        status: STATES.ACTIVE,
        session_id: sessionId,
        booking_token: bookingToken,
        expires_at: new Date(maxExpMs).toISOString(),
        lease_expires_at: new Date(leaseExpMs).toISOString(),
        remaining_seconds: config.session_duration_seconds,
        heartbeat_interval_ms: Math.floor((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) * 500),
        event: {
          title: config.title,
          banner_url: config.banner_url,
          thumbnail_url: config.thumbnail_url,
        },
      };
    }

    if (status === 'QUEUED') {
      const rank = Number(position);
      const sessionData = {
        session_id: sessionId,
        event_id: String(eventId),
        user_id: userId ? String(userId) : null,
        state: STATES.WAITING,
        joined_at: new Date(nowMs).toISOString(),
        ip: ip || null,
        device_id_hint: deviceId || null,
      };
      await redis.set(sessionKey, JSON.stringify(sessionData), {
        EX: DEFAULTS.SESSION_KEY_TTL_SEC,
      });

      return {
        enabled: true,
        status: STATES.WAITING,
        session_id: sessionId,
        position: rank,
        total_waiting: Number(queueLength),
        is_near_turn: rank < DEFAULTS.NEAR_TURN_THRESHOLD,
        poll_interval_ms: config.poll_interval_ms,
        estimated_wait_seconds: Math.ceil((rank + 1) * 3),
        event: {
          title: config.title,
          banner_url: config.banner_url,
          thumbnail_url: config.thumbnail_url,
        },
      };
    }

    if (status === 'SOLD_OUT') {
      return {
        enabled: true,
        status: STATES.SOLD_OUT,
        message: 'Sự kiện đã bán hết vé.',
        event: {
          title: config.title,
          banner_url: config.banner_url,
          thumbnail_url: config.thumbnail_url,
        },
      };
    }

    return {
      enabled: true,
      status: 'PAUSED',
      message: 'Hàng đợi đang tạm dừng phục vụ.',
    };
  }

  /**
   * Check status of a waiting room session (called by client polling or reconnect)
   */
  async getQueueStatus({ eventId, sessionId, userId = null }) {
    if (!sessionId) {
      throw new AppError('Session ID is required', 400);
    }

    const config = await this.getEventConfig(eventId);
    if (!config.enabled) {
      return {
        enabled: false,
        status: 'DIRECT_ACCESS',
      };
    }

    if (!redis.isOpen) {
      throw new AppError('Hệ thống đang bận, vui lòng thử lại.', 503);
    }

    const sessionKey = KEYS.SESSION(eventId, sessionId);
    const rawSession = await redis.get(sessionKey);
    if (!rawSession) {
      return {
        enabled: true,
        status: STATES.EXPIRED,
        message: 'Phiên chờ của bạn đã hết hạn hoặc không tồn tại.',
      };
    }

    const session = JSON.parse(rawSession);
    if (session.user_id && userId && String(session.user_id) !== String(userId)) {
      throw new AppError('Bạn không có quyền truy cập phiên hàng đợi này.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }

    const nowMs = Date.now();

    if (session.state === STATES.ACTIVE) {
      const maxExpMs = Number(session.max_expires_at_ms || session.expires_at_ms || 0);
      const activeLeaseRaw = await redis.hGet(KEYS.ACTIVE(eventId), sessionId);
      const leaseExpMs = activeLeaseRaw ? Number(activeLeaseRaw) : 0;

      if (maxExpMs <= nowMs || leaseExpMs <= nowMs) {
        await this.handleExpiredActiveSessions(eventId, [sessionId]);
        return {
          enabled: true,
          status: STATES.EXPIRED,
          message: 'Thời gian đặt vé của bạn đã hết.',
        };
      }

      const response = {
        enabled: true,
        status: STATES.ACTIVE,
        session_id: sessionId,
        expires_at: new Date(maxExpMs).toISOString(),
        lease_expires_at: new Date(leaseExpMs).toISOString(),
        remaining_seconds: Math.max(0, Math.floor((maxExpMs - nowMs) / 1000)),
        heartbeat_interval_ms: Math.floor((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) * 500),
        event: {
          title: config.title,
          banner_url: config.banner_url,
          thumbnail_url: config.thumbnail_url,
        },
      };

      // If newly admitted by AdmissionWorker and token not yet claimed via polling, issue once
      if (!session.token_claimed) {
        const { bookingToken, tokenHash } = await this.issueBookingToken({
          eventId,
          sessionId,
          userId: session.user_id || null,
          maxExpiresAtMs: maxExpMs,
          leaseExpiresAtMs: leaseExpMs,
          previousTokenHash: session.booking_token_hash,
        });
        session.booking_token_hash = tokenHash;
        session.token_claimed = true;
        await redis.set(sessionKey, JSON.stringify(session), { EX: DEFAULTS.SESSION_KEY_TTL_SEC });
        response.booking_token = bookingToken;
      }

      return response;
    }

    // If session was WAITING, check current rank in ZSET
    const rank = await redis.zRank(KEYS.QUEUE(eventId), sessionId);
    if (rank === null || rank === undefined) {
      const isActiveInMap = await redis.hGet(KEYS.ACTIVE(eventId), sessionId);
      if (isActiveInMap) {
        const updatedRaw = await redis.get(sessionKey);
        if (updatedRaw) {
          const updated = JSON.parse(updatedRaw);
          if (updated.state === STATES.ACTIVE) {
            const maxExpMs = Number(updated.max_expires_at_ms || updated.expires_at_ms || 0);
            const leaseExpMs = Number(isActiveInMap);
            const { bookingToken, tokenHash } = await this.issueBookingToken({
              eventId,
              sessionId,
              userId: updated.user_id || null,
              maxExpiresAtMs: maxExpMs,
              leaseExpiresAtMs: leaseExpMs,
              previousTokenHash: updated.booking_token_hash,
            });
            updated.booking_token_hash = tokenHash;
            updated.token_claimed = true;
            await redis.set(sessionKey, JSON.stringify(updated), { EX: DEFAULTS.SESSION_KEY_TTL_SEC });

            return {
              enabled: true,
              status: STATES.ACTIVE,
              session_id: sessionId,
              booking_token: bookingToken,
              expires_at: new Date(maxExpMs).toISOString(),
              lease_expires_at: new Date(leaseExpMs).toISOString(),
              remaining_seconds: Math.max(0, Math.floor((maxExpMs - nowMs) / 1000)),
              heartbeat_interval_ms: Math.floor((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) * 500),
              event: {
                title: config.title,
                banner_url: config.banner_url,
                thumbnail_url: config.thumbnail_url,
              },
            };
          }
        }
      }

      if (config.sold_out) {
        return {
          enabled: true,
          status: STATES.SOLD_OUT,
          message: 'Sự kiện đã bán hết vé.',
        };
      }

      return {
        enabled: true,
        status: STATES.EXPIRED,
        message: 'Phiên chờ không còn hợp lệ.',
      };
    }

    const totalWaiting = await redis.zCard(KEYS.QUEUE(eventId));

    return {
      enabled: true,
      status: STATES.WAITING,
      session_id: sessionId,
      position: rank,
      total_waiting: totalWaiting,
      is_near_turn: rank < DEFAULTS.NEAR_TURN_THRESHOLD,
      poll_interval_ms: config.poll_interval_ms,
      estimated_wait_seconds: Math.ceil((rank + 1) * 3),
      event: {
        title: config.title,
        banner_url: config.banner_url,
        thumbnail_url: config.thumbnail_url,
      },
    };
  }

  /**
   * Heartbeat to renew Active Booking Lease (NEVER extends PostgreSQL 15-min Ticket Hold)
   */
  async heartbeat({ eventId, sessionId = null, token = null, userId = null }) {
    if (!redis.isOpen) {
      throw new AppError('Hệ thống phòng chờ tạm thời gián đoạn.', 503, 'SERVICE_UNAVAILABLE');
    }

    const config = await this.getEventConfig(eventId);
    if (!config.enabled) {
      return { enabled: false, status: 'DIRECT_ACCESS' };
    }

    let targetSessionId = sessionId;
    let tokenHash = null;

    if (token) {
      const validation = await this.validateBookingToken(token, eventId, userId, sessionId);
      if (!validation.valid) {
        const statusCode = validation.statusCode || (validation.reason === 'SERVICE_UNAVAILABLE' ? 503 : 401);
        throw new AppError('Phiên đặt vé đã hết hạn hoặc không hợp lệ.', statusCode, 'WAITING_ROOM_TOKEN_EXPIRED');
      }
      targetSessionId = validation.payload.session_id;
      tokenHash = this.hashToken(token);
    }

    if (!targetSessionId) {
      throw new AppError('Session ID or Booking Token is required', 400);
    }

    const sessionKey = KEYS.SESSION(eventId, targetSessionId);
    const rawSession = await redis.get(sessionKey);
    if (!rawSession) {
      throw new AppError('Phiên đặt vé không tồn tại hoặc đã hết hạn.', 401, 'WAITING_ROOM_LEASE_EXPIRED');
    }

    const session = JSON.parse(rawSession);
    if (session.user_id && (!userId || String(session.user_id) !== String(userId))) {
      throw new AppError('Không có quyền gia hạn phiên đặt vé này.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }

    if (session.state !== STATES.ACTIVE) {
      throw new AppError('Phiên đặt vé không còn hoạt động.', 409, 'WAITING_ROOM_SESSION_INACTIVE');
    }

    const nowMs = Date.now();
    const maxExpMs = Number(session.max_expires_at_ms || session.expires_at_ms || 0);
    if (maxExpMs <= nowMs) {
      await this.handleExpiredActiveSessions(eventId, [targetSessionId]);
      throw new AppError('Thời gian giữ chỗ trong phòng chờ đã kết thúc.', 401, 'WAITING_ROOM_LEASE_EXPIRED');
    }

    const newLeaseExpMs = this._computeLeaseExpiry(nowMs, config, maxExpMs);
    const renewed = await redis.eval(LUA_SCRIPTS.RENEW_LEASE, {
      keys: [KEYS.ACTIVE(eventId), KEYS.ACTIVE_EXPIRY(eventId)],
      arguments: [targetSessionId, String(nowMs), String(newLeaseExpMs)],
    });

    if (Number(renewed) !== 1) {
      await this.handleExpiredActiveSessions(eventId, [targetSessionId]);
      throw new AppError('Active lease đã hết hạn hoặc bị thu hồi.', 401, 'WAITING_ROOM_LEASE_EXPIRED');
    }

    // Update token TTL & lease_expires_at_ms
    const activeTokenHash = tokenHash || session.booking_token_hash;
    if (activeTokenHash) {
      const tokenKey = KEYS.TOKEN(activeTokenHash);
      const rawToken = await redis.get(tokenKey);
      if (rawToken) {
        try {
          const parsedToken = JSON.parse(rawToken);
          parsedToken.lease_expires_at_ms = newLeaseExpMs;
          const ttlSec = Math.max(1, Math.ceil((newLeaseExpMs - nowMs) / 1000));
          await redis.set(tokenKey, JSON.stringify(parsedToken), { EX: ttlSec });
        } catch (_) {}
      }
    }

    session.lease_expires_at_ms = newLeaseExpMs;
    session.last_heartbeat_at = new Date(nowMs).toISOString();
    await redis.set(sessionKey, JSON.stringify(session), { EX: DEFAULTS.SESSION_KEY_TTL_SEC });

    return {
      enabled: true,
      status: STATES.ACTIVE,
      session_id: targetSessionId,
      expires_at: new Date(maxExpMs).toISOString(),
      lease_expires_at: new Date(newLeaseExpMs).toISOString(),
      remaining_seconds: Math.max(0, Math.floor((maxExpMs - nowMs) / 1000)),
      lease_remaining_seconds: Math.max(0, Math.floor((newLeaseExpMs - nowMs) / 1000)),
    };
  }

  /**
   * Leave Queue voluntarily
   */
  async leaveQueue({ eventId, sessionId, userId = null }) {
    if (!sessionId || !redis.isOpen) return { success: true };

    const sessionKey = KEYS.SESSION(eventId, sessionId);
    const raw = await redis.get(sessionKey);
    if (raw) {
      try {
        const s = JSON.parse(raw);
        if (s.user_id && userId && String(s.user_id) !== String(userId)) {
          throw new AppError('Không có quyền rời phiên của người khác.', 403, ErrorCodes.AUTH_FORBIDDEN);
        }
        if (s.booking_token_hash) {
          await redis.del(KEYS.TOKEN(s.booking_token_hash)).catch(() => {});
        }
        if (s.user_id) {
          const userSessionKey = KEYS.USER_SESSION(eventId, s.user_id);
          const mapped = await redis.get(userSessionKey);
          if (mapped === sessionId) {
            await redis.del(userSessionKey).catch(() => {});
          }
        }
        s.state = STATES.RELEASED;
        await redis.set(sessionKey, JSON.stringify(s), { EX: 3600 });
      } catch (err) {
        if (err instanceof AppError) throw err;
      }
    }

    await redis.zRem(KEYS.QUEUE(eventId), sessionId);
    await redis.eval(LUA_SCRIPTS.RELEASE_ACTIVE, {
      keys: [KEYS.ACTIVE(eventId), KEYS.ACTIVE_EXPIRY(eventId)],
      arguments: [sessionId],
    });

    return { success: true, message: 'Đã rời phòng chờ thành công.' };
  }

  /**
   * Release Active Slot (called when checkout completes or cancelled)
   */
  async releaseActiveSlot({ eventId, sessionId, token }) {
    if (!redis.isOpen) return;

    let targetSessionId = sessionId;

    if (token) {
      const tokenHash = this.hashToken(token);
      const tokenKey = KEYS.TOKEN(tokenHash);
      const raw = await redis.get(tokenKey);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          targetSessionId = targetSessionId || parsed.session_id;
        } catch (_) {}
        await redis.del(tokenKey);
      }
    }

    if (targetSessionId && eventId) {
      await redis.eval(LUA_SCRIPTS.RELEASE_ACTIVE, {
        keys: [KEYS.ACTIVE(eventId), KEYS.ACTIVE_EXPIRY(eventId)],
        arguments: [targetSessionId],
      });

      const sessionKey = KEYS.SESSION(eventId, targetSessionId);
      const raw = await redis.get(sessionKey);
      if (raw) {
        try {
          const s = JSON.parse(raw);
          if (s.booking_token_hash) {
            await redis.del(KEYS.TOKEN(s.booking_token_hash)).catch(() => {});
          }
          if (s.user_id) {
            const userSessionKey = KEYS.USER_SESSION(eventId, s.user_id);
            const mapped = await redis.get(userSessionKey);
            if (mapped === targetSessionId) {
              await redis.del(userSessionKey).catch(() => {});
            }
          }
          s.state = STATES.RELEASED;
          await redis.set(sessionKey, JSON.stringify(s), { EX: 3600 });
        } catch (_) {}
      }
    }
  }

  /**
   * Validate a booking token for Protected Booking APIs
   * Checks: hash lookup, Event ID, User ID, Queue Session ID (optional), Lease Status in Active Set, Expiry
   */
  async validateBookingToken(token, eventId, userId, expectedSessionId = null) {
    if (!token) return { valid: false, reason: 'MISSING_TOKEN', statusCode: 403 };
    if (!redis.isOpen) {
      logger.error('[WaitingRoom] Redis down during token validation. Failing closed.');
      return { valid: false, reason: 'SERVICE_UNAVAILABLE', statusCode: 503 };
    }

    const tokenHash = this.hashToken(token);
    const tokenKey = KEYS.TOKEN(tokenHash);
    const raw = await redis.get(tokenKey);

    if (!raw) {
      return { valid: false, reason: 'TOKEN_NOT_FOUND_OR_EXPIRED', statusCode: 401 };
    }

    try {
      const payload = JSON.parse(raw);
      if (String(payload.event_id) !== String(eventId)) {
        return { valid: false, reason: 'TOKEN_EVENT_MISMATCH', statusCode: 403 };
      }

      if (expectedSessionId && String(payload.session_id) !== String(expectedSessionId)) {
        return { valid: false, reason: 'TOKEN_SESSION_MISMATCH', statusCode: 409 };
      }

      const nowMs = Date.now();
      if (payload.max_expires_at_ms && Number(payload.max_expires_at_ms) <= nowMs) {
        return { valid: false, reason: 'TOKEN_EXPIRED', statusCode: 401 };
      }
      if (payload.lease_expires_at_ms && Number(payload.lease_expires_at_ms) <= nowMs) {
        return { valid: false, reason: 'LEASE_EXPIRED', statusCode: 401 };
      }
      if (payload.expires_at_ms && Number(payload.expires_at_ms) <= nowMs) {
        return { valid: false, reason: 'TOKEN_EXPIRED', statusCode: 401 };
      }

      if (userId !== undefined && userId !== null && payload.user_id && String(payload.user_id) !== String(userId)) {
        return { valid: false, reason: 'TOKEN_USER_MISMATCH', statusCode: 403 };
      }

      // Verify Lease Status in Active Hash
      const activeLeaseExp = await redis.hGet(KEYS.ACTIVE(eventId), payload.session_id);
      if (!activeLeaseExp || Number(activeLeaseExp) <= nowMs) {
        return { valid: false, reason: 'LEASE_REVOKED_OR_EXPIRED', statusCode: 401 };
      }

      return { valid: true, payload };
    } catch (e) {
      return { valid: false, reason: 'TOKEN_INVALID_PAYLOAD', statusCode: 401 };
    }
  }

  /**
   * Verify SSE connection ownership
   */
  async verifyStreamOwnership(eventId, sessionId, userId = null) {
    if (!sessionId || !redis.isOpen) {
      return { allowed: false, reason: 'INVALID_SESSION' };
    }
    const raw = await redis.get(KEYS.SESSION(eventId, sessionId));
    if (!raw) {
      return { allowed: false, reason: 'SESSION_NOT_FOUND' };
    }
    try {
      const session = JSON.parse(raw);
      if (session.user_id && (!userId || String(session.user_id) !== String(userId))) {
        return { allowed: false, reason: 'SESSION_OWNERSHIP_MISMATCH' };
      }
      return { allowed: true, session };
    } catch (_) {
      return { allowed: false, reason: 'CORRUPTED_SESSION' };
    }
  }

  /**
   * Evaluate Auto-Trigger Waiting Room with hysteresis, min active duration, and cooldown
   */
  async evaluateAutoTrigger(eventId, { rps = 0, dbPoolPressure = 0, apiLatencyMs = 0 } = {}) {
    const config = await this.getEventConfig(eventId);
    const auto = config.auto_trigger || AUTO_TRIGGER_DEFAULTS;
    if (!auto.auto_enabled) return { changed: false, enabled: config.enabled };

    // Respect Admin/Organizer manual override
    if (auto.manual_override === 'FORCE_ON') {
      if (!config.enabled) {
        await this.updateConfig(eventId, { enabled: true }, null, { source: 'MANUAL_OVERRIDE' });
        return { changed: true, enabled: true, reason: 'MANUAL_OVERRIDE_FORCE_ON' };
      }
      return { changed: false, enabled: true };
    }
    if (auto.manual_override === 'FORCE_OFF') {
      if (config.enabled) {
        await this.updateConfig(eventId, { enabled: false }, null, { source: 'MANUAL_OVERRIDE' });
        return { changed: true, enabled: false, reason: 'MANUAL_OVERRIDE_FORCE_OFF' };
      }
      return { changed: false, enabled: false };
    }

    const activeCount = config.enabled && redis.isOpen ? await redis.hLen(KEYS.ACTIVE(eventId)) : 0;
    const utilization = config.max_active > 0 ? activeCount / config.max_active : 0;

    const eventKey = String(eventId);
    const metaKey = KEYS.META(eventId);
    const nowMs = Date.now();
    let tsState = this.autoTriggerTimestamps.get(eventKey);
    if (!tsState) {
      tsState = { lastTriggeredAt: 0, lastDisabledAt: 0 };
      if (config.enabled && redis.isOpen) {
        tsState.lastTriggeredAt = Number((await redis.hGet(metaKey, 'auto_last_triggered_at')) || 0);
        tsState.lastDisabledAt = Number((await redis.hGet(metaKey, 'auto_last_disabled_at')) || 0);
      }
      this.autoTriggerTimestamps.set(eventKey, tsState);
    }
    const { lastTriggeredAt, lastDisabledAt } = tsState;

    const triggerHit =
      rps >= auto.rps_threshold ||
      utilization >= auto.utilization_threshold ||
      dbPoolPressure >= auto.db_pool_pressure_threshold ||
      apiLatencyMs >= auto.latency_ms_threshold;

    const hysteresis = auto.hysteresis_ratio || 0.7;
    const allBelowRecovery =
      rps <= auto.rps_threshold * hysteresis &&
      utilization <= auto.utilization_threshold * hysteresis &&
      dbPoolPressure <= auto.db_pool_pressure_threshold * hysteresis &&
      apiLatencyMs <= auto.latency_ms_threshold * hysteresis;

    if (!config.enabled && triggerHit) {
      const cooldownMs = (auto.cooldown_seconds || 180) * 1000;
      if (lastDisabledAt && nowMs - lastDisabledAt < cooldownMs) {
        return { changed: false, enabled: false, reason: 'COOLDOWN_ACTIVE' };
      }

      await this.updateConfig(eventId, { enabled: true }, null, {
        source: 'AUTO_TRIGGER',
        metrics: { rps, utilization, dbPoolPressure, apiLatencyMs },
      });
      tsState.lastTriggeredAt = nowMs;
      if (redis.isOpen) {
        await redis.hSet(metaKey, { auto_last_triggered_at: String(nowMs) });
      }
      logger.info(
        `[WaitingRoomAutoTrigger] ENABLED for event=${eventId} rps=${rps} util=${utilization.toFixed(2)} db=${dbPoolPressure.toFixed(2)} latency=${apiLatencyMs}ms`
      );
      return { changed: true, enabled: true, reason: 'THRESHOLD_EXCEEDED' };
    }

    if (config.enabled && allBelowRecovery) {
      const minActiveMs = (auto.min_active_seconds || 300) * 1000;
      if (lastTriggeredAt && nowMs - lastTriggeredAt < minActiveMs) {
        return { changed: false, enabled: true, reason: 'MIN_ACTIVE_DURATION' };
      }
      const waitingCount = redis.isOpen ? await redis.zCard(KEYS.QUEUE(eventId)) : 0;
      if (waitingCount > 0) {
        return { changed: false, enabled: true, reason: 'QUEUE_NOT_EMPTY' };
      }

      await this.updateConfig(eventId, { enabled: false }, null, {
        source: 'AUTO_TRIGGER',
        metrics: { rps, utilization, dbPoolPressure, apiLatencyMs },
      });
      tsState.lastDisabledAt = nowMs;
      if (redis.isOpen) {
        await redis.hSet(metaKey, { auto_last_disabled_at: String(nowMs) });
      }
      logger.info(
        `[WaitingRoomAutoTrigger] DISABLED for event=${eventId} rps=${rps} util=${utilization.toFixed(2)} db=${dbPoolPressure.toFixed(2)} latency=${apiLatencyMs}ms`
      );
      return { changed: true, enabled: false, reason: 'LOAD_RECOVERED' };
    }

    return { changed: false, enabled: config.enabled };
  }

  /**
   * Check if event tickets are sold out in Postgres
   */
  async checkSoldOut(eventId) {
    const res = await db.query(
      `SELECT 
        COALESCE(SUM(tt.quantity), 0) AS total_quantity
       FROM ticket_types tt
       JOIN event_sessions es ON es.id = tt.event_session_id
       WHERE es.event_id = $1 AND es.status != 'CANCELLED'`,
      [eventId]
    );

    const totalQty = parseInt(res.rows[0]?.total_quantity || 0, 10);
    if (totalQty === 0) return true;

    const soldRes = await db.query(
      `SELECT COUNT(*)::int AS sold_count
       FROM tickets t
       JOIN event_sessions es ON es.id = t.event_session_id
       WHERE es.event_id = $1 AND t.status IN ('VALID', 'USED')`,
      [eventId]
    );
    const soldCount = parseInt(soldRes.rows[0]?.sold_count || 0, 10);

    return soldCount >= totalQty;
  }

  async assertCanManageWaitingRoom(eventId, actor = null) {
    if (!actor) return;
    const roles = (Array.isArray(actor.roles) ? actor.roles : [actor.role])
      .filter(Boolean)
      .map((r) => String(r).toUpperCase());

    if (roles.includes('ADMIN') || roles.includes('SUPER_ADMIN')) {
      return;
    }

    const userId = actor.sub || actor.id;
    const { rows } = await db.query(
      `SELECT e.id, o.user_id AS organizer_user_id
       FROM events e
       LEFT JOIN organizers o ON o.id = e.organizer_id
       WHERE e.id = $1
       LIMIT 1`,
      [eventId]
    );

    if (rows.length === 0) {
      throw new AppError('Event not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (!userId || String(rows[0].organizer_user_id) !== String(userId)) {
      throw new AppError('Bạn không có quyền quản lý phòng chờ của sự kiện này.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }
  }

  /**
   * Update Waiting Room configuration (Admin/Organizer or Auto-Trigger)
   */
  async updateConfig(eventId, payload, actor = null, auditMeta = null) {
    await this.assertCanManageWaitingRoom(eventId, actor);
    const {
      enabled,
      max_active,
      session_duration_seconds,
      lease_ttl_seconds,
      disconnect_grace_seconds,
      poll_interval_ms,
      admission_batch_size,
      is_paused,
      sold_out,
      auto_trigger,
    } = payload;

    const currentRes = await db.query(
      'SELECT waiting_room_config FROM events WHERE id = $1',
      [eventId]
    );
    if (currentRes.rows.length === 0) {
      throw new AppError('Event not found', 404);
    }

    const currentConfig = currentRes.rows[0].waiting_room_config || {};
    const mergedAutoTrigger = auto_trigger
      ? { ...AUTO_TRIGGER_DEFAULTS, ...(currentConfig.auto_trigger || {}), ...auto_trigger }
      : currentConfig.auto_trigger;

    const newConfig = {
      ...currentConfig,
      ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
      ...(max_active !== undefined ? { max_active: Math.max(1, Number(max_active)) } : {}),
      ...(session_duration_seconds !== undefined
        ? { session_duration_seconds: Math.max(60, Number(session_duration_seconds)) }
        : {}),
      ...(lease_ttl_seconds !== undefined
        ? { lease_ttl_seconds: Math.max(30, Number(lease_ttl_seconds)) }
        : {}),
      ...(disconnect_grace_seconds !== undefined
        ? { disconnect_grace_seconds: Math.max(10, Number(disconnect_grace_seconds)) }
        : {}),
      ...(poll_interval_ms !== undefined ? { poll_interval_ms: Math.max(1000, Number(poll_interval_ms)) } : {}),
      ...(admission_batch_size !== undefined
        ? { admission_batch_size: Math.max(1, Number(admission_batch_size)) }
        : {}),
      ...(is_paused !== undefined ? { is_paused: Boolean(is_paused) } : {}),
      ...(sold_out !== undefined ? { sold_out: Boolean(sold_out) } : {}),
      ...(mergedAutoTrigger ? { auto_trigger: mergedAutoTrigger } : {}),
    };

    await db.query(
      'UPDATE events SET waiting_room_config = $1, updated_at = NOW() WHERE id = $2',
      [JSON.stringify(newConfig), eventId]
    );

    this.invalidateConfigCache(eventId);

    if (redis.isOpen && (newConfig.enabled || currentConfig.enabled || payload.reset_queue)) {
      if (payload.reset_queue) {
        await redis.del([
          KEYS.QUEUE(eventId),
          KEYS.ACTIVE(eventId),
          KEYS.ACTIVE_EXPIRY(eventId),
        ]);
      }
      const metaKey = KEYS.META(eventId);
      await redis.hSet(metaKey, {
        initialized: '1',
        enabled: newConfig.enabled ? '1' : '0',
        max_active: String(newConfig.max_active || DEFAULTS.MAX_ACTIVE),
        session_duration_seconds: String(newConfig.session_duration_seconds || DEFAULTS.SESSION_DURATION_SEC),
        lease_ttl_seconds: String(newConfig.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC),
        disconnect_grace_seconds: String(newConfig.disconnect_grace_seconds || DEFAULTS.DISCONNECT_GRACE_SEC),
        poll_interval_ms: String(newConfig.poll_interval_ms || DEFAULTS.POLL_INTERVAL_MS),
        admission_batch_size: String(newConfig.admission_batch_size || DEFAULTS.ADMISSION_BATCH_SIZE),
        is_paused: newConfig.is_paused ? '1' : '0',
        sold_out: newConfig.sold_out ? '1' : '0',
        auto_trigger: JSON.stringify(newConfig.auto_trigger || AUTO_TRIGGER_DEFAULTS),
      });

      if (newConfig.enabled) {
        await redis.sAdd(KEYS.ACTIVE_EVENTS_SET, String(eventId));
      } else {
        await redis.sRem(KEYS.ACTIVE_EVENTS_SET, String(eventId));
      }
    }

    if (newConfig.enabled) {
      this.worker?.ensureEventActive?.(eventId);
    } else {
      this.worker?.notifyEventDisabled?.(eventId);
    }

    if (auditMeta?.source === 'AUTO_TRIGGER') {
      logSecurityEvent({
        userId: null,
        eventId,
        action: SecurityActions.WAITING_ROOM_AUTO_TRIGGER || 'WAITING_ROOM_AUTO_TRIGGER',
        details: { enabled: newConfig.enabled, ...auditMeta },
      }).catch(() => {});
    }

    return newConfig;
  }

  /**
   * Get Live Statistics for Admin Dashboard
   */
  async getAdminStats(eventId, actor = null) {
    await this.assertCanManageWaitingRoom(eventId, actor);
    const config = await this.getEventConfig(eventId);
    if (!redis.isOpen) {
      return {
        enabled: config.enabled,
        waiting_count: 0,
        active_count: 0,
        total_admitted: 0,
        is_paused: config.is_paused,
        sold_out: config.sold_out,
        auto_trigger: config.auto_trigger,
        redis_status: 'DISCONNECTED',
      };
    }

    const [waitingCount, activeCount, totalAdmitted] = await Promise.all([
      redis.zCard(KEYS.QUEUE(eventId)),
      redis.hLen(KEYS.ACTIVE(eventId)),
      redis.hGet(KEYS.META(eventId), 'total_admitted').then((v) => parseInt(v || '0', 10)),
    ]);

    return {
      enabled: config.enabled,
      max_active: config.max_active,
      session_duration_seconds: config.session_duration_seconds,
      lease_ttl_seconds: config.lease_ttl_seconds,
      disconnect_grace_seconds: config.disconnect_grace_seconds,
      waiting_count: waitingCount,
      active_count: activeCount,
      available_slots: Math.max(0, config.max_active - activeCount),
      total_admitted: totalAdmitted,
      is_paused: config.is_paused,
      sold_out: config.sold_out,
      auto_trigger: config.auto_trigger,
      redis_status: 'CONNECTED',
    };
  }
}

module.exports = new WaitingRoomService();
