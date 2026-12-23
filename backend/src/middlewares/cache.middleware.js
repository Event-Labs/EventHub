const { client: redis } = require('../infrastructure/redis/redis.client');
const logger = require('../core/logger');

const MAX_L1_CACHE_ENTRIES = 150;
const MAX_CACHE_PAYLOAD_BYTES = 512 * 1024;
const SINGLE_FLIGHT_TIMEOUT_MS = 15000;
const l1Cache = new Map();
const inFlightRequests = new Map(); // cacheKey -> { promise, settle }

function createInFlightEntry(cacheKey) {
  let settled = false;
  let resolveFn;
  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });

  const timer = setTimeout(() => {
    settle(null);
  }, SINGLE_FLIGHT_TIMEOUT_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  const settle = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (inFlightRequests.get(cacheKey)?.promise === promise) {
      inFlightRequests.delete(cacheKey);
    }
    resolveFn(result || null);
  };

  const entry = { promise, settle };
  inFlightRequests.set(cacheKey, entry);
  return entry;
}

function getL1(key) {
  const entry = l1Cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    l1Cache.delete(key);
    return null;
  }
  l1Cache.delete(key);
  l1Cache.set(key, entry);
  return entry.payload;
}

function setL1(key, payload, ttlSeconds) {
  if (!payload || payload.length > MAX_CACHE_PAYLOAD_BYTES) return;
  if (l1Cache.has(key)) {
    l1Cache.delete(key);
  } else if (l1Cache.size >= MAX_L1_CACHE_ENTRIES) {
    const oldestKey = l1Cache.keys().next().value;
    if (oldestKey !== undefined) {
      l1Cache.delete(oldestKey);
    }
  }
  l1Cache.set(key, {
    payload,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

function deleteL1Pattern(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const regex = new RegExp(`^${escaped}$`);
  let deleted = 0;
  for (const key of l1Cache.keys()) {
    if (regex.test(key)) {
      l1Cache.delete(key);
      deleted += 1;
    }
  }
  return deleted;
}

/**
 * Cache middleware lưu kết quả GET vào L1 memory + Redis theo TTL (giây)
 * Tự động phân tách cache giữa khách vãng lai và người dùng đăng nhập (để không lộ is_favorited)
 *
 * @param {number} ttlSeconds Thời gian cache tính bằng giây (mặc định 15s)
 * @param {object} options Cấu hình tùy biến
 * @param {boolean} options.isUserSpecific Có phân biệt cache theo userId hay không (mặc định: auto nếu có req.user)
 */
const cacheMiddleware = (ttlSeconds = 15, options = {}) => {
  return async (req, res, next) => {
    // Chỉ cache các request GET
    if (req.method !== 'GET') {
      return next();
    }

    // Xác định cache key
    const userSuffix = req.user?.sub ? `:u_${req.user.sub}` : ':public';
    const cacheKey = `cache:${req.originalUrl}${options.isUserSpecific !== false ? userSuffix : ''}`;

    const l1Hit = getL1(cacheKey);
    if (l1Hit) {
      res.setHeader('X-Cache', 'HIT-L1');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).send(l1Hit);
    }

    try {
      if (redis.isOpen) {
        const cachedData = await redis.get(cacheKey);
        if (cachedData) {
          setL1(cacheKey, cachedData, ttlSeconds);
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.status(200).send(cachedData);
        }
      }
    } catch (err) {
      logger.warn(`[Redis Cache] Lỗi đọc cache key ${cacheKey}: ${err.message}`);
    }

    // Single-flight coalescing: nếu cùng cacheKey đang có request đi query DB, chờ dùng chung kết quả
    const existingInFlight = inFlightRequests.get(cacheKey);
    if (existingInFlight) {
      const shared = await existingInFlight.promise;
      if (shared && shared.statusCode === 200 && shared.payload) {
        res.setHeader('X-Cache', 'HIT-COALESCED');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.status(200).send(shared.payload);
      }
      // Leader không trả 200 hoặc bị lỗi/timeout -> thử lại L1 rồi cho request này tự xử lý bình thường
      const retryL1 = getL1(cacheKey);
      if (retryL1) {
        res.setHeader('X-Cache', 'HIT-L1');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.status(200).send(retryL1);
      }
    }

    const inFlight = createInFlightEntry(cacheKey);
    if (typeof res.on === 'function') {
      res.on('close', () => inFlight.settle(null));
      res.on('finish', () => inFlight.settle(null));
    }

    res.setHeader('X-Cache', 'MISS');

    // Bắt hàm res.json để tự động lưu vào L1 + Redis khi response trả về 200
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 200) {
        try {
          const serialized = JSON.stringify(body);
          if (serialized.length <= MAX_CACHE_PAYLOAD_BYTES) {
            setL1(cacheKey, serialized, ttlSeconds);
            if (redis.isOpen) {
              redis
                .set(cacheKey, serialized, { EX: ttlSeconds })
                .catch((err) => {
                  logger.warn(`[Redis Cache] Lỗi ghi cache key ${cacheKey}: ${err.message}`);
                });
            }
            inFlight.settle({ statusCode: 200, payload: serialized });
          } else {
            inFlight.settle(null);
          }
        } catch (err) {
          logger.warn(`[Cache] Lỗi serialize key ${cacheKey}: ${err.message}`);
          inFlight.settle(null);
        }
      } else {
        inFlight.settle(null);
      }
      return originalJson(body);
    };

    next();
  };
};

/**
 * Xóa các cache key khớp với pattern (dùng khi Organizer hoặc Admin cập nhật sự kiện)
 * Ví dụ: clearCachePattern('cache:/api/events*')
 */
const clearCachePattern = async (pattern = 'cache:/api/events*') => {
  deleteL1Pattern(pattern);
  try {
    if (!redis.isOpen) return 0;
    const keys = await redis.keys(pattern);
    if (keys.length > 0) {
      const deleted = await redis.del(keys);
      logger.info(`[Redis Cache] Đã xóa ${deleted} cache keys với pattern: ${pattern}`);
      return deleted;
    }
    return 0;
  } catch (err) {
    logger.error(`[Redis Cache] Lỗi khi xóa cache pattern ${pattern}: ${err.message}`);
    return 0;
  }
};

module.exports = {
  cacheMiddleware,
  clearCachePattern,
};
