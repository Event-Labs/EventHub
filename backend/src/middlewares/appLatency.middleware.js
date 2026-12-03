const MAX_LATENCY_SAMPLES = 50;
const latencySamples = [];

function normalizeRequestPath(req) {
    const raw = req.originalUrl || req.url || req.path || '';
    const withoutQuery = String(raw).split('?')[0];
    if (withoutQuery.length > 1) {
        return withoutQuery.replace(/\/+$/, '');
    }
    return withoutQuery;
}

function recordLatencySample(durationMs) {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    latencySamples.push(durationMs);
    if (latencySamples.length > MAX_LATENCY_SAMPLES) {
        latencySamples.shift();
    }
}

/**
 * Middleware recording request processing time (ms) into an in-memory
 * sliding window of the latest 50 requests, skipping /internal/metrics.
 */
function appLatencyMiddleware(req, res, next) {
    if (normalizeRequestPath(req) === '/internal/metrics') {
        return next();
    }

    const startNs = process.hrtime.bigint();
    let recorded = false;

    const finalize = () => {
        if (recorded) return;
        recorded = true;
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        recordLatencySample(durationMs);
    };

    res.once('finish', finalize);
    return next();
}

function getAverageAppLatencyMs() {
    if (latencySamples.length === 0) return 0;
    const sum = latencySamples.reduce((acc, value) => acc + value, 0);
    return Number((sum / latencySamples.length).toFixed(2));
}

function getLatencySampleCount() {
    return latencySamples.length;
}

function resetLatencySamples() {
    latencySamples.length = 0;
}

module.exports = {
    MAX_LATENCY_SAMPLES,
    appLatencyMiddleware,
    recordLatencySample,
    getAverageAppLatencyMs,
    getLatencySampleCount,
    resetLatencySamples,
};

