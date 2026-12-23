const EventEmitter = require('events');

jest.mock('../infrastructure/redis/redis.client', () => ({
  client: {
    isOpen: false,
    get: jest.fn(),
    set: jest.fn().mockResolvedValue('OK'),
    keys: jest.fn().mockResolvedValue([]),
    del: jest.fn().mockResolvedValue(0),
  },
}));

jest.mock('../core/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { cacheMiddleware, clearCachePattern } = require('./cache.middleware');

function createMockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = null;
  res.setHeader = (k, v) => {
    res.headers[k] = v;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.send = (payload) => {
    res.body = payload;
    res.emit('finish');
    return res;
  };
  res.json = (obj) => {
    res.body = JSON.stringify(obj);
    res.emit('finish');
    return res;
  };
  return res;
}

describe('cacheMiddleware single-flight & caching', () => {
  beforeEach(async () => {
    await clearCachePattern('cache:*');
  });

  test('coalesces concurrent cache misses into a single downstream handler execution', async () => {
    const mw = cacheMiddleware(10, { isUserSpecific: false });
    let dbCalls = 0;

    const handler = (req, res) => {
      dbCalls += 1;
      setTimeout(() => {
        res.status(200).json({ ok: true, dbCalls });
      }, 25);
    };

    const runReq = () =>
      new Promise((resolve) => {
        const req = { method: 'GET', originalUrl: '/api/events/sessions/s1/seats' };
        const res = createMockRes();
        res.on('finish', () => resolve(res));
        mw(req, res, () => handler(req, res));
      });

    const results = await Promise.all([runReq(), runReq(), runReq(), runReq(), runReq()]);
    expect(dbCalls).toBe(1);
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(results.filter((r) => r.headers['X-Cache'] === 'MISS')).toHaveLength(1);
    expect(results.filter((r) => r.headers['X-Cache'] === 'HIT-COALESCED')).toHaveLength(4);
    expect(results.every((r) => JSON.parse(r.body).ok === true)).toBe(true);

    // Subsequent call hits L1 directly
    const cachedRes = await runReq();
    expect(dbCalls).toBe(1);
    expect(cachedRes.headers['X-Cache']).toBe('HIT-L1');
  });

  test('does not hang followers when leader responds with non-200 error', async () => {
    const mw = cacheMiddleware(10, { isUserSpecific: false });
    let calls = 0;

    const handler = (req, res) => {
      calls += 1;
      const attempt = calls;
      setTimeout(() => {
        if (attempt === 1) {
          res.status(500).json({ error: 'transient' });
        } else {
          res.status(200).json({ ok: true, attempt });
        }
      }, 15);
    };

    const runReq = () =>
      new Promise((resolve) => {
        const req = { method: 'GET', originalUrl: '/api/events/sessions/s2/seats' };
        const res = createMockRes();
        res.on('finish', () => resolve(res));
        mw(req, res, () => handler(req, res));
      });

    const [r1, r2] = await Promise.all([runReq(), runReq()]);
    expect(calls).toBe(2);
    expect(r1.statusCode).toBe(500);
    expect(r2.statusCode).toBe(200);
    expect(JSON.parse(r2.body).ok).toBe(true);
  });
});

