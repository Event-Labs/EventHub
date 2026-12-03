const http = require('http');
const jwt = require('jsonwebtoken');

jest.mock('../auth/auth.repository', () => ({
    findUserById: jest.fn(),
}));

const authRepository = require('../auth/auth.repository');
const app = require('../../app');
const env = require('../../config/env');
const {
    parseServerNodes,
    verifyInternalKey,
    getLocalServerMetrics,
} = require('./serverHealth.service');
const { resetLatencySamples } = require('../../middlewares/appLatency.middleware');

function startHttpServer(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({
                server,
                port: addr.port,
                url: `http://127.0.0.1:${addr.port}`,
            });
        });
    });
}

function closeHttpServer(server) {
    return new Promise((resolve) => {
        if (!server) return resolve();
        server.close(() => resolve());
    });
}

describe('Multi-Server Health & Latency Monitoring', () => {
    const originalEnv = {
        INTERNAL_METRICS_KEY: process.env.INTERNAL_METRICS_KEY,
        SERVER_NODES: process.env.SERVER_NODES,
        AI_SERVER_NODES: process.env.AI_SERVER_NODES,
    };

    beforeEach(() => {
        resetLatencySamples();
        jest.clearAllMocks();
        process.env.AI_SERVER_NODES = '';
    });

    afterEach(() => {
        if (originalEnv.INTERNAL_METRICS_KEY === undefined) {
            delete process.env.INTERNAL_METRICS_KEY;
        } else {
            process.env.INTERNAL_METRICS_KEY = originalEnv.INTERNAL_METRICS_KEY;
        }
        if (originalEnv.SERVER_NODES === undefined) {
            delete process.env.SERVER_NODES;
        } else {
            process.env.SERVER_NODES = originalEnv.SERVER_NODES;
        }
        if (originalEnv.AI_SERVER_NODES === undefined) {
            delete process.env.AI_SERVER_NODES;
        } else {
            process.env.AI_SERVER_NODES = originalEnv.AI_SERVER_NODES;
        }
    });

    it('parses arbitrary N server nodes with whitespace trimming, deduplication, and trailing slash normalization', () => {
        const parsed = parseServerNodes(
            ' sv-1 | https://sv1.domain.com/ , sv-2|https://sv2.domain.com , sv-1|https://duplicate.domain.com , , sv-3 | http://127.0.0.1:3003/ , bad-entry '
        );
        expect(parsed).toHaveLength(4);
        expect(parsed[0]).toEqual({ id: 'sv-1', url: 'https://sv1.domain.com' });
        expect(parsed[1]).toEqual({ id: 'sv-2', url: 'https://sv2.domain.com' });
        expect(parsed[2]).toEqual({ id: 'sv-3', url: 'http://127.0.0.1:3003' });
        expect(parsed[3]).toMatchObject({ id: 'bad-entry', configError: expect.any(String) });
    });

    it('validates internal key strictly and rejects empty or mismatched keys', () => {
        expect(verifyInternalKey('secret-123', 'secret-123')).toBe(true);
        expect(verifyInternalKey('wrong', 'secret-123')).toBe(false);
        expect(verifyInternalKey('', '')).toBe(false);
        expect(verifyInternalKey(undefined, 'secret-123')).toBe(false);
    });

    it('returns local server metrics structure', async () => {
        const metrics = await getLocalServerMetrics();
        expect(typeof metrics.uptimeSec).toBe('number');
        expect(typeof metrics.ramUsagePercent).toBe('number');
        expect(typeof metrics.cpuLoad1m).toBe('number');
        expect(typeof metrics.cpuUsagePercent).toBe('number');
        expect(typeof metrics.cpuCores).toBe('number');
        expect(typeof metrics.platform).toBe('string');
        expect(typeof metrics.hostname).toBe('string');
        expect(typeof metrics.avgAppLatencyMs).toBe('number');
    });

    it('enforces x-internal-key on GET /internal/metrics and returns 403 or 200', async () => {
        process.env.INTERNAL_METRICS_KEY = 'super-secret-internal-key';
        const appSrv = await startHttpServer(app);

        try {
            const missingRes = await fetch(`${appSrv.url}/internal/metrics`);
            expect(missingRes.status).toBe(403);

            const wrongRes = await fetch(`${appSrv.url}/internal/metrics`, {
                headers: { 'x-internal-key': 'invalid-key' },
            });
            expect(wrongRes.status).toBe(403);

            const okRes = await fetch(`${appSrv.url}/internal/metrics`, {
                headers: { 'x-internal-key': 'super-secret-internal-key' },
            });
            expect(okRes.status).toBe(200);
            const body = await okRes.json();
            expect(body).toEqual({
                uptimeSec: expect.any(Number),
                ramUsagePercent: expect.any(Number),
                cpuLoad1m: expect.any(Number),
                cpuUsagePercent: expect.any(Number),
                cpuCores: expect.any(Number),
                platform: expect.any(String),
                hostname: expect.any(String),
                avgAppLatencyMs: expect.any(Number),
            });
        } finally {
            await closeHttpServer(appSrv.server);
        }
    });

    it('requires ADMIN auth on GET /api/admin/servers-health and fans out in parallel with 2000ms timeout', async () => {
        const internalKey = 'cluster-secret-key';
        process.env.INTERNAL_METRICS_KEY = internalKey;

        // Node 1: healthy
        const healthyNode = await startHttpServer((req, res) => {
            if (req.url === '/internal/metrics' && req.headers['x-internal-key'] === internalKey) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    uptimeSec: 3600,
                    ramUsagePercent: 48.5,
                    cpuLoad1m: 0.42,
                    avgAppLatencyMs: 12.3,
                }));
            }
            res.writeHead(403);
            return res.end();
        });

        // Node 2: hangs past 2000ms timeout
        let slowTimeoutHandle;
        const slowNode = await startHttpServer((_req, res) => {
            slowTimeoutHandle = setTimeout(() => {
                if (!res.writableEnded) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ uptimeSec: 10, ramUsagePercent: 10, cpuLoad1m: 0, avgAppLatencyMs: 1 }));
                }
            }, 3500);
        });

        // Node 3: returns HTTP 502
        const errorNode = await startHttpServer((_req, res) => {
            res.writeHead(502, { 'Content-Type': 'text/plain' });
            res.end('Bad Gateway');
        });

        // Node 4: closed port (connection refused)
        const deadNode = await startHttpServer((_req, res) => res.end());
        await closeHttpServer(deadNode.server);

        process.env.SERVER_NODES = `sv-1|${healthyNode.url}, sv-2|${slowNode.url}, sv-3|${errorNode.url}, sv-4|${deadNode.url}`;
        const appSrv = await startHttpServer(app);

        try {
            // Unauthenticated -> 401
            const unauthRes = await fetch(`${appSrv.url}/api/admin/servers-health`);
            expect(unauthRes.status).toBe(401);

            // Non-admin -> 403
            authRepository.findUserById.mockResolvedValue({ id: 'cust-1', status: 'ACTIVE' });
            const customerToken = jwt.sign({ sub: 'cust-1', roles: ['CUSTOMER'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
            const forbiddenRes = await fetch(`${appSrv.url}/api/admin/servers-health`, {
                headers: { Authorization: `Bearer ${customerToken}` },
            });
            expect(forbiddenRes.status).toBe(403);

            // Admin -> 200 with parallel fan-out capped around 2000ms
            authRepository.findUserById.mockResolvedValue({ id: 'admin-1', status: 'ACTIVE' });
            const adminToken = jwt.sign({ sub: 'admin-1', roles: ['ADMIN'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });

            const startMs = Date.now();
            const adminRes = await fetch(`${appSrv.url}/api/admin/servers-health`, {
                headers: { Authorization: `Bearer ${adminToken}` },
            });
            const elapsedMs = Date.now() - startMs;

            expect(adminRes.status).toBe(200);
            expect(elapsedMs).toBeLessThan(2800);

            const payload = await adminRes.json();
            expect(payload.success).toBe(true);
            expect(payload.data.checkedAt).toEqual(expect.any(String));
            expect(payload.data.summary).toEqual({ total: 4, up: 1, down: 3 });

            const [sv1, sv2, sv3, sv4] = payload.data.servers;
            expect(sv1).toMatchObject({
                id: 'sv-1',
                url: healthyNode.url,
                status: 'UP',
                pingMs: expect.any(Number),
                uptimeSec: 3600,
                ramUsagePercent: 48.5,
                cpuLoad1m: 0.42,
                avgAppLatencyMs: 12.3,
            });
            expect(sv2).toMatchObject({
                id: 'sv-2',
                status: 'DOWN',
                error: expect.stringMatching(/timed out/i),
            });
            expect(sv3).toMatchObject({
                id: 'sv-3',
                status: 'DOWN',
                error: expect.stringMatching(/HTTP 502/),
            });
            expect(sv4).toMatchObject({
                id: 'sv-4',
                status: 'DOWN',
                error: expect.any(String),
            });
        } finally {
            clearTimeout(slowTimeoutHandle);
            await closeHttpServer(appSrv.server);
            await closeHttpServer(healthyNode.server);
            await closeHttpServer(slowNode.server);
            await closeHttpServer(errorNode.server);
        }
    });

    it('classifies AI_SERVER_NODES separately with GPU metrics and Ollama fallback', async () => {
        const internalKey = 'cluster-secret-key';
        process.env.INTERNAL_METRICS_KEY = internalKey;

        const backendNode = await startHttpServer((req, res) => {
            if (req.url === '/internal/metrics' && req.headers['x-internal-key'] === internalKey) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    uptimeSec: 1200,
                    ramUsagePercent: 32.1,
                    cpuLoad1m: 0.25,
                    avgAppLatencyMs: 5.4,
                }));
            }
            res.writeHead(403);
            return res.end();
        });

        const aiInternalNode = await startHttpServer((req, res) => {
            if (req.url === '/internal/metrics' && req.headers['x-internal-key'] === internalKey) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    uptimeSec: 7200,
                    ramUsagePercent: 54.0,
                    cpuLoad1m: 1.2,
                    cpuUsagePercent: 35.0,
                    cpuCores: 8,
                    platform: 'linux',
                    hostname: 'ai-gpu-box',
                    avgAppLatencyMs: 18.2,
                    gpu: {
                        name: 'NVIDIA GeForce RTX 4090',
                        utilizationPercent: 64.5,
                        memoryUsedMb: 8192,
                        memoryTotalMb: 24576,
                        memoryUsagePercent: 33.3,
                        temperatureC: 61,
                    },
                }));
            }
            res.writeHead(403);
            return res.end();
        });

        const ollamaOnlyNode = await startHttpServer((req, res) => {
            if (req.url === '/internal/metrics') {
                res.writeHead(404);
                return res.end('404 page not found');
            }
            if (req.url === '/api/tags') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ models: [{ name: 'eventhub-qwen3:latest' }] }));
            }
            if (req.url === '/api/ps') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    models: [{ name: 'eventhub-qwen3:latest', size_vram: 4294967296 }],
                }));
            }
            res.writeHead(404);
            return res.end();
        });

        process.env.SERVER_NODES = `server-1|${backendNode.url}`;
        process.env.AI_SERVER_NODES = `ai-1|${aiInternalNode.url}, ai-2|${ollamaOnlyNode.url}`;
        const appSrv = await startHttpServer(app);

        try {
            authRepository.findUserById.mockResolvedValue({ id: 'admin-1', status: 'ACTIVE' });
            const adminToken = jwt.sign({ sub: 'admin-1', roles: ['ADMIN'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });

            const res = await fetch(`${appSrv.url}/api/admin/servers-health`, {
                headers: { Authorization: `Bearer ${adminToken}` },
            });
            expect(res.status).toBe(200);
            const payload = await res.json();

            expect(payload.data.summary).toEqual({ total: 3, up: 3, down: 0 });
            expect(payload.data.backendSummary).toEqual({ total: 1, up: 1, down: 0 });
            expect(payload.data.aiSummary).toEqual({ total: 2, up: 2, down: 0 });

            expect(payload.data.servers[0]).toMatchObject({ id: 'server-1', type: 'backend', status: 'UP' });
            expect(payload.data.aiServers[0]).toMatchObject({
                id: 'ai-1',
                type: 'ai',
                status: 'UP',
                metricsSource: 'internal',
                gpu: {
                    name: 'NVIDIA GeForce RTX 4090',
                    utilizationPercent: 64.5,
                    memoryUsedMb: 8192,
                    memoryTotalMb: 24576,
                    temperatureC: 61,
                },
            });
            expect(payload.data.aiServers[1]).toMatchObject({
                id: 'ai-2',
                type: 'ai',
                status: 'UP',
                metricsSource: 'ollama',
                modelsCount: 1,
                gpu: {
                    name: 'Ollama GPU',
                    memoryUsedMb: 4096,
                },
            });
        } finally {
            await closeHttpServer(appSrv.server);
            await closeHttpServer(backendNode.server);
            await closeHttpServer(aiInternalNode.server);
            await closeHttpServer(ollamaOnlyNode.server);
        }
    });
});

