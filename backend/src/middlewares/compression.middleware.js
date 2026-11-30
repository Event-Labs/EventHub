const zlib = require('zlib');

const MIN_COMPRESS_BYTES = 1024;

/**
 * Compresses large JSON/text API responses using gzip while keeping SSE streams uncompressed.
 */
function gzipMiddleware(req, res, next) {
  if (req.method === 'HEAD') return next();
  if (req.path && req.path.includes('/notifications/stream')) return next();

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    return next();
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.headersSent) {
      return originalJson(body);
    }

    const contentType = String(res.getHeader('Content-Type') || '');
    const cacheControl = String(res.getHeader('Cache-Control') || '');
    if (
      contentType.includes('text/event-stream') ||
      res.getHeader('Content-Encoding') ||
      /\bno-transform\b/i.test(cacheControl)
    ) {
      return originalJson(body);
    }

    const payload = JSON.stringify(body);
    const byteLength = Buffer.byteLength(payload, 'utf8');
    if (byteLength < MIN_COMPRESS_BYTES) {
      return originalJson(body);
    }

    return zlib.gzip(payload, (err, compressed) => {
      if (err || res.headersSent) {
        return originalJson(body);
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return res.send(compressed);
    });
  };

  return next();
}

module.exports = gzipMiddleware;
