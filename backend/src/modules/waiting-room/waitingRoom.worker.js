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
    this.activeEvents = new Set();
    this.emptyTicks = 0;
    this._tickInFlight = false;
  }

  hasActiveEvent(eventId) {
    return this.activeEvents.has(String(eventId));
  }

  /**
   * Check PostgreSQL once on startup (0 Redis commands).
   * Only starts the worker if at least one event has Waiting Room enabled.
   */
  async bootstrapFromDatabase() {
    const res = await pool.query(
      `SELECT id
       FROM events
       WHERE deleted_at IS NULL
         AND (waiting_room_config->>'enabled')::boolean = true`
    );

    if (!res.rows || res.rows.length === 0) {
      logger.info('[AdmissionWorker] No events have Waiting Room enabled. Staying idle (on-demand mode).');
      return { started: false, activeCount: 0 };
    }

    for (const row of res.rows) {
      const eventId = String(row.id);
      this.activeEvents.add(eventId);
      if (redis.isOpen) {
        await redis.sAdd(KEYS.ACTIVE_EVENTS_SET, eventId).catch(() => {});
      }
    }

    this.start();
    return { started: true, activeCount: res.rows.length };
  }

  ensureEventActive(eventId) {
    if (eventId) {
      this.activeEvents.add(String(eventId));
    }
    this.emptyTicks = 0;
    if (!this.isRunning) {
      this.start();
    }
  }

  notifyEventDisabled(eventId) {
    if (eventId) {
      this.activeEvents.delete(String(eventId));
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.emptyTicks = 0;
    logger.info(`[AdmissionWorker] Started Virtual Waiting Room Admission Worker (workerId=${this.workerId}).`);

    this.intervalId = setInterval(async () => {
      if (this._tickInFlight) return;
      this._tickInFlight = true;
      try {
        await this.processActiveQueues();
      } catch (err) {
        logger.error('[AdmissionWorker] Error in worker tick:', err);
      } finally {
        this._tickInFlight = false;
      }
    }, this.tickIntervalMs);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    this._tickInFlight = false;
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
    return waitingRoomService.collectSystemMetrics(eventId);
  }

  async processActiveQueues() {
    if (!redis.isOpen) return;

    this.tickCount += 1;
    const redisEventIds = await redis.sMembers(KEYS.ACTIVE_EVENTS_SET);
    const mergedEventIds = new Set([
      ...(Array.isArray(redisEventIds) ? redisEventIds.map(String) : []),
      ...this.activeEvents,
    ]);

    if (mergedEventIds.size === 0) {
      this.emptyTicks += 1;
      if (this.emptyTicks >= 2 && this.isRunning) {
        logger.info('[AdmissionWorker] No active waiting rooms remaining. Returning to idle mode.');
        this.stop();
      }
      return;
    }

    this.emptyTicks = 0;

    for (const eventId of mergedEventIds) {
      try {
        await this.processEventAdmission(eventId);
      } catch (err) {
        if (err?.statusCode === 404) {
          this.activeEvents.delete(String(eventId));
          await redis.sRem(KEYS.ACTIVE_EVENTS_SET, eventId).catch(() => {});
          logger.warn(`[AdmissionWorker] Removed non-existent event ${eventId} from active waiting rooms.`);
          continue;
        }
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
        this.activeEvents.delete(String(eventId));
        await redis.sRem(KEYS.ACTIVE_EVENTS_SET, eventId).catch(() => {});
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

const admissionWorker = new AdmissionWorker();
waitingRoomService.registerWorker(admissionWorker);
module.exports = admissionWorker;
