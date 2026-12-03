const EventEmitter = require('events');
const {
    MAX_LATENCY_SAMPLES,
    appLatencyMiddleware,
    recordLatencySample,
    getAverageAppLatencyMs,
    getLatencySampleCount,
    resetLatencySamples,
} = require('./appLatency.middleware');

describe('appLatency.middleware', () => {
    beforeEach(() => {
        resetLatencySamples();
    });

    it('keeps a sliding window of the latest 50 request latencies in RAM', () => {
        for (let i = 1; i <= 50; i += 1) {
            recordLatencySample(10);
        }
        expect(getLatencySampleCount()).toBe(MAX_LATENCY_SAMPLES);
        expect(getAverageAppLatencyMs()).toBe(10);

        // Push 10 more samples of 60ms -> window keeps 40 samples of 10ms + 10 samples of 60ms = avg 20ms
        for (let i = 0; i < 10; i += 1) {
            recordLatencySample(60);
        }
        expect(getLatencySampleCount()).toBe(MAX_LATENCY_SAMPLES);
        expect(getAverageAppLatencyMs()).toBe(20);
    });

    it('records completed HTTP requests and skips /internal/metrics', () => {
        const next = jest.fn();

        // /internal/metrics should be skipped completely
        const skippedReq = { originalUrl: '/internal/metrics?probe=1', path: '/internal/metrics' };
        const skippedRes = new EventEmitter();
        appLatencyMiddleware(skippedReq, skippedRes, next);
        skippedRes.emit('finish');
        expect(next).toHaveBeenCalledTimes(1);
        expect(getLatencySampleCount()).toBe(0);

        // Normal API request should be recorded on response finish
        const apiReq = { originalUrl: '/api/events', path: '/api/events' };
        const apiRes = new EventEmitter();
        appLatencyMiddleware(apiReq, apiRes, next);
        apiRes.emit('finish');
        expect(next).toHaveBeenCalledTimes(2);
        expect(getLatencySampleCount()).toBe(1);
        expect(getAverageAppLatencyMs()).toBeGreaterThanOrEqual(0);
    });
});

