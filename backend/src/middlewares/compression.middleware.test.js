const zlib = require('zlib');
const gzipMiddleware = require('./compression.middleware');

describe('gzipMiddleware', () => {
  function createMockRes(headers = {}) {
    const outHeaders = new Map(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    let sentBody = null;
    const res = {
      headersSent: false,
      getHeader: (k) => outHeaders.get(k.toLowerCase()),
      setHeader: (k, v) => outHeaders.set(k.toLowerCase(), v),
      removeHeader: (k) => outHeaders.delete(k.toLowerCase()),
      json: jest.fn((body) => {
        sentBody = body;
        return res;
      }),
      send: jest.fn((body) => {
        sentBody = body;
        return res;
      }),
      getSentBody: () => sentBody,
      getOutHeaders: () => outHeaders,
    };
    return res;
  }

  it('compresses JSON payloads >= 1KB when Accept-Encoding includes gzip', async () => {
    const req = { method: 'GET', path: '/api/events/sample', headers: { 'accept-encoding': 'gzip, deflate' } };
    const res = createMockRes();
    const next = jest.fn();

    gzipMiddleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);

    const largeBody = { data: { description: 'x'.repeat(2500) } };
    res.json(largeBody);

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(res.getOutHeaders().get('content-encoding')).toBe('gzip');
    expect(res.send).toHaveBeenCalledTimes(1);
    const unzipped = zlib.gunzipSync(res.getSentBody()).toString('utf8');
    expect(JSON.parse(unzipped)).toEqual(largeBody);
  });

  it('skips SSE notifications stream and preserves uncompressed output', () => {
    const req = { method: 'GET', path: '/api/notifications/stream', headers: { 'accept-encoding': 'gzip' } };
    const res = createMockRes();
    const originalJson = res.json;
    const next = jest.fn();

    gzipMiddleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.json).toBe(originalJson);
  });
});
