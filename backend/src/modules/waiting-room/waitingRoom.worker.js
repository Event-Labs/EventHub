const crypto = require('crypto');
const { client: redis } = require('../../infrastructure/redis/redis.client');
const { pool } = require('../../infrastructure/database/db.client');
const logger = require('../../core/logger');
const waitingRoomService = require('./waitingRoom.service');
const WAITING_ROOM_CONSTANTS = require('./waitingRoom.constants');
const LUA_SCRIPTS = require('./waitingRoom.lua');

const { STATES, KEYS, DEFAULTS } = WAITING_ROOM_CONSTANTS;

class AdmissionWorker {
  constructor() {
    this.intervalId = null;
    this.isRunning = false;
    this.tickIntervalMs = 1500; // Tick every 1.5s
    this.workerId = crypto.randomUUID();
    this.tickCount = 0;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    logger.info(`[AdmissionWorker] Started Virtual Waiting Room Admission Worker (workerId=${this.workerId}).`);

    waitingRoomService.initPubSub().catch((err) => {
      logger.warn(`[AdmissionWorker] PubSub init error: ${err.message}`);
    });

    this.intervalId = setInterval(async () => {
      try {
        await this.processActiveQueues();
      } catch (err) {
        logger.error('[AdmissionWorker] Error in worker tick:', err);
      }
    }, this.tickIntervalMs);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    waitingRoomService.closePubSub().catch(() => {});
    logger.info('[AdmissionWorker] Stopped Admission Worker.');
  }

  async _acquireEventLock(eventId) {
    if (!redis.isOpen) return false;
    try {
      const lockKey = KEYS.ADMISSION_LOCK(eventId);
      const acquired = await redis.set(lockKey, this.workerId, { NX: true, PX: 1200 });
      return acquired === 'OK';
    } catch (_) {
      return false;
    }
  }

  async _releaseEventLock(eventId) {
    if (!redis.isOpen) return;
    try {
      const lockKey = KEYS.ADMISSION_LOCK(eventId);
      const current = await redis.get(lockKey);
      if (current === this.workerId) {
        await redis.del(lockKey);
      }
    } catch (_) {}
  }

  async _collectAutoTriggerMetrics(eventId) {
    let rps = 0;
    if (redis.isOpen) {
      const nowSec = Math.floor(Date.now() / 1000);
      const counts = await Promise.all(
        [0, 1, 2, 3, 4].map((offset) =>
          redis.get(KEYS.METRICS_RPS(eventId, nowSec - offset)).then((v) => parseInt(v || '0', 10) || 0)
        )
      );
      rps = counts.reduce((a, b) => a + b, 0) / 5;
    }

    const totalPool = pool.totalCount || 1;
    const waitingPool = pool.waitingCount || 0;
    const maxPool = pool.options?.max || 20;
    const dbPoolPressure = Math.min(1, (waitingPool + totalPool) / Math.max(1, maxPool));

    let apiLatencyMs = 0;
    try {
      const { getLatencySnapshot } = require('../../middlewares/appLatency.middleware');
      if (typeof getLatencySnapshot === 'function') {
        const snap = getLatencySnapshot();
        apiLatencyMs = Number(snap?.p95Ms || snap?.avgMs || 0);
      }
    } catch (_) {}

    return { rps, dbPoolPressure, apiLatencyMs };
  }

  async processActiveQueues() {
    if (!redis.isOpen) return;

    this.tickCount += 1;
    const eventIds = await redis.sMembers(KEYS.ACTIVE_EVENTS_SET);
    if (!eventIds || eventIds.length === 0) return;

    for (const eventId of eventIds) {
      try {
        await this.processEventAdmission(eventId);
      } catch (err) {
        if (String(err?.message || '').includes('max requests limit exceeded')) {
          return;
        }
        logger.error(`[AdmissionWorker] Error processing admissions for event ${eventId}:`, err);
      }
    }
  }

  async processEventAdmission(eventId) {
    const locked = await this._acquireEventLock(eventId);
    if (!locked) return;

    try {
      const config = await waitingRoomService.getEventConfig(eventId);

      // Evaluate auto-trigger every ~6 ticks (~9s) if auto_enabled is configured
      if (config.auto_trigger?.auto_enabled && this.tickCount % 6 === 0) {
        const metrics = await this._collectAutoTriggerMetrics(eventId);
        await waitingRoomService.evaluateAutoTrigger(eventId, metrics).catch((err) => {
          logger.warn(`[AdmissionWorker] Auto-trigger evaluation failed for ${eventId}: ${err.message}`);
        });
      }

      if (!config.enabled) {
        if (!config.auto_trigger?.auto_enabled) {
          await redis.sRem(KEYS.ACTIVE_EVENTS_SET, eventId).catch(() => {});
        }
        return;
      }
      if (config.is_paused || config.sold_out) {
        return;
      }

      const nowMs = Date.now();
      const maxDurationMs = config.session_duration_seconds * 1000;
      const initialLeaseMs =
        ((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) +
          (config.disconnect_grace_seconds || DEFAULTS.DISCONNECT_GRACE_SEC)) *
        1000;
      const leaseDurationMs = Math.min(initialLeaseMs, maxDurationMs);

      const result = await redis.eval(LUA_SCRIPTS.ADMIT_BATCH, {
        keys: [
          KEYS.QUEUE(eventId),
          KEYS.ACTIVE(eventId),
          KEYS.ACTIVE_EXPIRY(eventId),
          KEYS.META(eventId),
        ],
        arguments: [
          String(nowMs),
          String(config.max_active),
          String(config.admission_batch_size),
          String(leaseDurationMs),
        ],
      });

      const [admittedCount, currentActive, admittedSessionIds, leaseExpiresAtMs, expiredSessionIds] = result;

      // Cleanup expired active sessions & any abandoned holds
      if (Array.isArray(expiredSessionIds) && expiredSessionIds.length > 0) {
        await waitingRoomService.handleExpiredActiveSessions(eventId, expiredSessionIds);
      }

      if (admittedCount > 0 && Array.isArray(admittedSessionIds)) {
        logger.info(
          `[AdmissionWorker] Admitted ${admittedCount} users for event ${eventId}. Active: ${currentActive}/${config.max_active}`
        );

        const leaseExpMs = Number(leaseExpiresAtMs);
        const maxExpMs = nowMs + maxDurationMs;
        const maxExpiresAtIso = new Date(maxExpMs).toISOString();
        const leaseExpiresAtIso = new Date(leaseExpMs).toISOString();

        for (const sessionId of admittedSessionIds) {
          try {
            const sessionKey = KEYS.SESSION(eventId, sessionId);
            const rawSession = await redis.get(sessionKey);
            let existingSession = {};
            if (rawSession) {
              try {
                existingSession = JSON.parse(rawSession);
              } catch (_) {}
            }
            const userId = existingSession.user_id || null;

            const { bookingToken, tokenHash } = await waitingRoomService.issueBookingToken({
              eventId,
              sessionId,
              userId,
              maxExpiresAtMs: maxExpMs,
              leaseExpiresAtMs: leaseExpMs,
              previousTokenHash: existingSession.booking_token_hash,
            });

            // Store ONLY token hash in Redis session (never plaintext booking_token)
            const sessionData = {
              ...existingSession,
              session_id: sessionId,
              event_id: String(eventId),
              user_id: userId,
              state: STATES.ACTIVE,
              booking_token_hash: tokenHash,
              token_claimed: false,
              admitted_at: new Date(nowMs).toISOString(),
              last_heartbeat_at: new Date(nowMs).toISOString(),
              max_expires_at_ms: maxExpMs,
              lease_expires_at_ms: leaseExpMs,
              expires_at_ms: maxExpMs,
              expires_at: maxExpiresAtIso,
            };
            delete sessionData.booking_token;

            await redis.set(sessionKey, JSON.stringify(sessionData), {
              EX: DEFAULTS.SESSION_KEY_TTL_SEC,
            });

            // Broadcast across all backend instances via Redis Pub/Sub
            await waitingRoomService.publishSSE(eventId, sessionId, 'ADMITTED', {
              status: STATES.ACTIVE,
              session_id: sessionId,
              booking_token: bookingToken,
              expires_at: maxExpiresAtIso,
              lease_expires_at: leaseExpiresAtIso,
              remaining_seconds: config.session_duration_seconds,
              heartbeat_interval_ms: Math.floor((config.lease_ttl_seconds || DEFAULTS.LEASE_TTL_SEC) * 500),
            });
          } catch (subErr) {
            logger.error(`[AdmissionWorker] Failed to finalize admission for session ${sessionId}:`, subErr);
          }
        }
      }
    } finally {
      await this._releaseEventLock(eventId);
    }
  }
}

module.exports = new AdmissionWorker();
