const authRepository = require('../../modules/auth/auth.repository');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');

const REDIS_TTL_SECONDS = parseInt(process.env.AUTH_USER_CACHE_TTL_SEC || '30', 10);
const L1_TTL_MS = parseInt(process.env.AUTH_USER_L1_TTL_MS || '5000', 10);
const L1_MAX_ENTRIES = 1000;

const l1UserCache = new Map(); // userId -> { data, expiresAt }
const inFlightFetches = new Map(); // userId -> Promise<object|null>

function cacheKeyFor(userId) {
  return `auth:user:${userId}`;
}

function projectAuthUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    status: user.status,
    lock_reason: user.lock_reason ?? null,
    locked_at: user.locked_at ?? null,
    locked_until: user.locked_until ?? null,
    password_changed_at: user.password_changed_at ?? null,
    email_verified: Boolean(user.email_verified),
    created_at: user.created_at ?? null,
  };
}

function getL1(userId) {
  const entry = l1UserCache.get(userId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    l1UserCache.delete(userId);
    return null;
  }
  return entry.data;
}

function setL1(userId, data) {
  if (L1_TTL_MS <= 0) return;
  if (l1UserCache.has(userId)) {
    l1UserCache.delete(userId);
  } else if (l1UserCache.size >= L1_MAX_ENTRIES) {
    const oldest = l1UserCache.keys().next().value;
    if (oldest !== undefined) l1UserCache.delete(oldest);
  }
  l1UserCache.set(userId, { data, expiresAt: Date.now() + L1_TTL_MS });
}

async function getAuthUserById(userId) {
  if (!userId) return null;

  // Keep unit tests deterministic when mocking authRepository.findUserById
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_AUTH_USER_CACHE_IN_TEST !== 'true') {
    return authRepository.findUserById(userId);
  }

  const key = String(userId);
  const l1Hit = getL1(key);
  if (l1Hit) return l1Hit;

  try {
    if (redisClient && redisClient.isOpen) {
      const raw = await redisClient.get(cacheKeyFor(key));
      if (raw) {
        const parsed = JSON.parse(raw);
        setL1(key, parsed);
        return parsed;
      }
    }
  } catch (_) {}

  if (inFlightFetches.has(key)) {
    return inFlightFetches.get(key);
  }

  const fetchPromise = (async () => {
    const dbUser = await authRepository.findUserById(key);
    const projected = projectAuthUser(dbUser);
    if (projected) {
      setL1(key, projected);
      try {
        if (redisClient && redisClient.isOpen && REDIS_TTL_SECONDS > 0) {
          redisClient
            .set(cacheKeyFor(key), JSON.stringify(projected), { EX: REDIS_TTL_SECONDS })
            .catch(() => {});
        }
      } catch (_) {}
    }
    return projected;
  })().finally(() => {
    inFlightFetches.delete(key);
  });

  inFlightFetches.set(key, fetchPromise);
  return fetchPromise;
}

async function invalidateAuthUserCache(userId) {
  if (!userId) return;
  const key = String(userId);
  l1UserCache.delete(key);
  try {
    if (redisClient && redisClient.isOpen) {
      await redisClient.del(cacheKeyFor(key));
    }
  } catch (_) {}
}

function clearLocalAuthUserCache() {
  l1UserCache.clear();
  inFlightFetches.clear();
}

module.exports = {
  getAuthUserById,
  invalidateAuthUserCache,
  clearLocalAuthUserCache,
};

