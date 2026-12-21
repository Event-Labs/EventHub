const crypto = require('crypto');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');
const AppError = require('../errors/AppError');
const ErrorCodes = require('../errors/errorCodes');
const logger = require('../logger');

const IDEMPOTENCY_TTL_SECONDS = 900; // 15 minutes

function computeRequestHash(userId, method, path, body) {
  const normalized = {
    userId: userId || 'anonymous',
    method: String(method || '').toUpperCase(),
    path: String(path || '').toLowerCase(),
    body: body || {},
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

const SAFE_UNLOCK_LUA = `
  local raw = redis.call('GET', KEYS[1])
  if raw then
      local data = cjson.decode(raw)
      if data and data.lockToken == ARGV[1] then
          return redis.call('DEL', KEYS[1])
      end
  end
  return 0
`;

class IdempotencyService {
  getRedisKey(key, userId = null) {
    return `idempotency:${userId || 'anonymous'}:${key}`;
  }

  /**
   * Check if idempotency key has been used or is in flight
   * Returns cached response if available, or acquires lock with a unique lockToken.
   */
  async lockOrGetCached(key, userId, method, path, body) {
    if (!key) return null;

    const redisKey = this.getRedisKey(key, userId);
    const requestHash = computeRequestHash(userId, method, path, body);
    const lockToken = crypto.randomUUID();

    try {
      const inProgressData = JSON.stringify({
        status: 'IN_PROGRESS',
        requestHash,
        lockToken,
        userId: userId || 'anonymous',
        createdAt: Date.now(),
      });

      // Atomic lock acquisition: returns 'OK' ONLY if key did not exist before
      // Lease TTL: 120 seconds to prevent premature expiration on long transactions
      const acquired = await redisClient.set(redisKey, inProgressData, { EX: 120, NX: true });

      if (acquired === 'OK') {
        // Successfully acquired lock as the single permitted execution
        return { isCached: false, redisKey, requestHash, lockToken };
      }

      // Key already exists: fetch existing state to evaluate cached response or concurrent conflict
      const raw = await redisClient.get(redisKey);
      if (raw) {
        let entry;
        try {
          entry = JSON.parse(raw);
        } catch (_) {
          entry = null;
        }

        if (entry) {
          if (entry.requestHash !== requestHash) {
            throw new AppError(
              'Idempotency-Key đã được sử dụng với nội dung yêu cầu khác.',
              400,
              ErrorCodes.INVALID_INPUT,
            );
          }

          if (entry.status === 'IN_PROGRESS') {
            throw new AppError(
              'Yêu cầu tương tự đang được xử lý. Vui lòng chờ trong giây lát.',
              409,
              ErrorCodes.CONCURRENT_UPDATE,
            );
          }

          if (entry.status === 'COMPLETED' && entry.response) {
            logger.info(`[IDEMPOTENCY] Cache hit for key=${key}`);
            return { isCached: true, response: entry.response };
          }
        }
      }

      // Fallback if previous entry expired between NX check and GET: try acquire once more
      const retryAcquired = await redisClient.set(redisKey, inProgressData, { EX: 120, NX: true });
      if (retryAcquired === 'OK') {
        return { isCached: false, redisKey, requestHash, lockToken };
      }

      throw new AppError(
        'Yêu cầu tương tự đang được xử lý. Vui lòng chờ trong giây lát.',
        409,
        ErrorCodes.CONCURRENT_UPDATE,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error('[IDEMPOTENCY] Error in lockOrGetCached:', err.message);
      return null;
    }
  }

  /**
   * Save completed response for idempotency key
   */
  async saveResponse(key, requestHash, responseData, statusCode = 200, lockToken = null, userId = null) {
    if (!key) return;
    const redisKey = this.getRedisKey(key, userId);
    try {
      if (lockToken) {
        const raw = await redisClient.get(redisKey);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.lockToken && parsed.lockToken !== lockToken) {
              return; // Do not overwrite another owner's lock/response
            }
          } catch (_) {}
        }
      }
      const completedData = JSON.stringify({
        status: 'COMPLETED',
        requestHash,
        lockToken,
        response: {
          statusCode,
          data: responseData,
        },
        completedAt: Date.now(),
      });
      await redisClient.set(redisKey, completedData, { EX: IDEMPOTENCY_TTL_SECONDS });
    } catch (err) {
      logger.error('[IDEMPOTENCY] Error in saveResponse:', err.message);
    }
  }

  /**
   * Clear in-progress lock safely, strictly verifying lock ownership token.
   * NEVER deletes a lock when lockToken is missing or does not match.
   */
  async clearLock(key, lockToken = null, userId = null) {
    if (!key || !lockToken) return;
    const redisKey = this.getRedisKey(key, userId);
    try {
      try {
        await redisClient.eval(SAFE_UNLOCK_LUA, {
          keys: [redisKey],
          arguments: [String(lockToken)],
        });
        return;
      } catch (_) {
        // Fallback for engines without Lua cjson: check ownership explicitly before DEL
        const raw = await redisClient.get(redisKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.lockToken === String(lockToken)) {
            await redisClient.del(redisKey);
          }
        }
      }
    } catch (err) {
      logger.error('[IDEMPOTENCY] Error in clearLock:', err.message);
    }
  }
}

module.exports = new IdempotencyService();
