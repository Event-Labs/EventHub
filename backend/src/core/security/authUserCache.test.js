const mockRedisStore = new Map();

jest.mock('../../infrastructure/redis/redis.client', () => ({
  client: {
    isOpen: true,
    get: jest.fn(async (k) => mockRedisStore.get(k) || null),
    set: jest.fn(async (k, v) => {
      mockRedisStore.set(k, v);
      return 'OK';
    }),
    del: jest.fn(async (k) => {
      mockRedisStore.delete(k);
      return 1;
    }),
  },
}));

jest.mock('../../modules/auth/auth.repository', () => ({
  findUserById: jest.fn(),
}));

const authRepository = require('../../modules/auth/auth.repository');
const {
  getAuthUserById,
  invalidateAuthUserCache,
  clearLocalAuthUserCache,
} = require('./authUserCache');

describe('authUserCache', () => {
  const prevEnable = process.env.ENABLE_AUTH_USER_CACHE_IN_TEST;

  beforeEach(() => {
    process.env.ENABLE_AUTH_USER_CACHE_IN_TEST = 'true';
    mockRedisStore.clear();
    clearLocalAuthUserCache();
    authRepository.findUserById.mockReset();
  });

  afterAll(() => {
    if (prevEnable === undefined) delete process.env.ENABLE_AUTH_USER_CACHE_IN_TEST;
    else process.env.ENABLE_AUTH_USER_CACHE_IN_TEST = prevEnable;
  });

  test('caches projected user without password_hash and deduplicates concurrent fetches', async () => {
    authRepository.findUserById.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                id: 'u-1',
                status: 'ACTIVE',
                password_hash: 'SECRET_HASH',
                email_verified: true,
                created_at: '2026-01-01T00:00:00Z',
                password_changed_at: null,
              }),
            15
          )
        )
    );

    const [a, b, c] = await Promise.all([
      getAuthUserById('u-1'),
      getAuthUserById('u-1'),
      getAuthUserById('u-1'),
    ]);

    expect(authRepository.findUserById).toHaveBeenCalledTimes(1);
    expect(a.status).toBe('ACTIVE');
    expect(a.password_hash).toBeUndefined();
    expect(b).toEqual(a);
    expect(c).toEqual(a);

    // Next read hits L1 cache
    const d = await getAuthUserById('u-1');
    expect(authRepository.findUserById).toHaveBeenCalledTimes(1);
    expect(d.status).toBe('ACTIVE');
  });

  test('invalidateAuthUserCache clears both L1 and Redis immediately', async () => {
    authRepository.findUserById
      .mockResolvedValueOnce({
        id: 'u-2',
        status: 'ACTIVE',
        email_verified: true,
        created_at: '2026-01-01T00:00:00Z',
      })
      .mockResolvedValueOnce({
        id: 'u-2',
        status: 'LOCKED',
        lock_reason: 'Violation',
        email_verified: true,
        created_at: '2026-01-01T00:00:00Z',
      });

    const first = await getAuthUserById('u-2');
    expect(first.status).toBe('ACTIVE');

    await invalidateAuthUserCache('u-2');

    const second = await getAuthUserById('u-2');
    expect(second.status).toBe('LOCKED');
    expect(second.lock_reason).toBe('Violation');
    expect(authRepository.findUserById).toHaveBeenCalledTimes(2);
  });
});

