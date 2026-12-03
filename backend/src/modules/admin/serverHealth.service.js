const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const env = require('../../config/env');
const { getAverageAppLatencyMs } = require('../../middlewares/appLatency.middleware');

const INTERNAL_REQUEST_TIMEOUT_MS = 2000;
const CPU_MIN_SAMPLE_MS = 500;
const CPU_STALE_SAMPLE_MS = 15000;
const CPU_FRESH_WINDOW_MS = 150;

let prevCpuSnapshot = null;
let lastCpuUsagePercent = null;

function readCpuTotals() {
    const cpus = os.cpus();
    if (!Array.isArray(cpus) || cpus.length === 0) {
        return { idle: 0, total: 0, cores: 0, ts: Date.now() };
    }

    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
        const times = cpu?.times || {};
        const coreIdle = Number(times.idle) || 0;
        const coreTotal =
            (Number(times.user) || 0) +
            (Number(times.nice) || 0) +
            (Number(times.sys) || 0) +
            (Number(times.irq) || 0) +
            coreIdle;
        idle += coreIdle;
        total += coreTotal;
    }

    return { idle, total, cores: cpus.length, ts: Date.now() };
}

function computeCpuPercent(prev, curr) {
    const totalDelta = curr.total - prev.total;
    const idleDelta = curr.idle - prev.idle;
    if (totalDelta <= 0) return 0;
    const busyRatio = (totalDelta - idleDelta) / totalDelta;
    return Number(Math.min(100, Math.max(0, busyRatio * 100)).toFixed(1));
}

async function sampleCpuUsage() {
    const now = Date.now();

    if (
        prevCpuSnapshot &&
        lastCpuUsagePercent !== null &&
        now - prevCpuSnapshot.ts < CPU_MIN_SAMPLE_MS
    ) {
        return {
            cpuUsagePercent: lastCpuUsagePercent,
            cpuCores: prevCpuSnapshot.cores || os.cpus().length || 1,
        };
    }

    if (
        prevCpuSnapshot &&
        now - prevCpuSnapshot.ts >= CPU_MIN_SAMPLE_MS &&
        now - prevCpuSnapshot.ts <= CPU_STALE_SAMPLE_MS
    ) {
        const curr = readCpuTotals();
        const usage = computeCpuPercent(prevCpuSnapshot, curr);
        prevCpuSnapshot = curr;
        lastCpuUsagePercent = usage;
        return {
            cpuUsagePercent: usage,
            cpuCores: curr.cores || 1,
        };
    }

    // Initial or stale baseline: take a short live window so CPU% reflects current load
    const startSnap = readCpuTotals();
    await new Promise((resolve) => setTimeout(resolve, CPU_FRESH_WINDOW_MS));
    const endSnap = readCpuTotals();
    const usage = computeCpuPercent(startSnap, endSnap);
    prevCpuSnapshot = endSnap;
    lastCpuUsagePercent = usage;
    return {
        cpuUsagePercent: usage,
        cpuCores: endSnap.cores || 1,
    };
}

function getRamUsagePercent() {
    if (process.platform === 'linux') {
        try {
            const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
            const totalMatch = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m);
            const availMatch = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
            if (totalMatch && availMatch) {
                const totalKb = Number(totalMatch[1]);
                const availKb = Number(availMatch[1]);
                if (totalKb > 0) {
                    return Number((((totalKb - availKb) / totalKb) * 100).toFixed(1));
                }
            }
        } catch {
            // Fall back to os.totalmem()/os.freemem()
        }
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return totalMem > 0
        ? Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1))
        : 0;
}

/**
 * Constant-time verification of the shared internal metrics key.
 */
function verifyInternalKey(providedKey, expectedKey) {
    if (typeof providedKey !== 'string' || typeof expectedKey !== 'string') {
        return false;
    }
    const provided = providedKey.trim();
    const expected = expectedKey.trim();
    if (!provided || !expected) {
        return false;
    }

    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Parses SERVER_NODES formatted as "id|url,id2|url2" with whitespace trimming.
 */
function parseServerNodes(rawNodes) {
    if (!rawNodes || typeof rawNodes !== 'string') {
        return [];
    }

    const parsed = rawNodes
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const sepIndex = entry.indexOf('|');
            if (sepIndex === -1) {
                return {
                    id: entry,
                    url: null,
                    configError: 'Invalid node format (expected id|url)',
                };
            }

            const id = entry.slice(0, sepIndex).trim();
            const rawUrl = entry.slice(sepIndex + 1).trim();

            if (!id || !rawUrl) {
                return {
                    id: id || entry,
                    url: rawUrl || null,
                    configError: 'Missing node id or url',
                };
            }

            let parsedUrl;
            try {
                parsedUrl = new URL(rawUrl);
            } catch {
                return {
                    id,
                    url: rawUrl,
                    configError: 'Invalid server URL',
                };
            }

            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
                return {
                    id,
                    url: rawUrl,
                    configError: `Unsupported protocol: ${parsedUrl.protocol}`,
                };
            }

            return {
                id,
                url: rawUrl.replace(/\/+$/, ''),
            };
        });

    const deduped = new Map();
    for (const node of parsed) {
        if (!deduped.has(node.id)) {
            deduped.set(node.id, node);
        }
    }
    return Array.from(deduped.values());
}

/**
 * Collects local process & host health metrics (Windows & Linux) without Redis or DB I/O.
 */
async function getLocalServerMetrics() {
    const ramUsagePercent = getRamUsagePercent();
    const { cpuUsagePercent, cpuCores } = await sampleCpuUsage();

    const platform = process.platform;
    const rawLoad1m = Array.isArray(os.loadavg()) ? Number(os.loadavg()[0]) || 0 : 0;
    // Windows os.loadavg() always returns [0, 0, 0]; derive load-equivalent from live CPU usage
    const cpuLoad1m = platform === 'win32'
        ? Number(((cpuUsagePercent / 100) * cpuCores).toFixed(2))
        : Number(rawLoad1m.toFixed(2));

    return {
        uptimeSec: Math.floor(process.uptime()),
        ramUsagePercent,
        cpuLoad1m,
        cpuUsagePercent,
        cpuCores,
        platform,
        hostname: os.hostname(),
        avgAppLatencyMs: getAverageAppLatencyMs(),
    };
}

function formatNodeError(err) {
    if (!err) return 'Unknown error';
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        return `Request timed out after ${INTERNAL_REQUEST_TIMEOUT_MS}ms`;
    }
    if (err.cause && typeof err.cause === 'object') {
        const code = err.cause.code ? `${err.cause.code}: ` : '';
        return `${code}${err.cause.message || err.message || 'Connection failed'}`.trim();
    }
    return err.message || 'Connection failed';
}

function extractGpuPayload(rawGpu) {
    if (!rawGpu || typeof rawGpu !== 'object') return null;
    const util = rawGpu.utilizationPercent !== undefined && rawGpu.utilizationPercent !== null
        ? Number(rawGpu.utilizationPercent)
        : null;
    const memUsed = rawGpu.memoryUsedMb !== undefined && rawGpu.memoryUsedMb !== null
        ? Number(rawGpu.memoryUsedMb)
        : null;
    const memTotal = rawGpu.memoryTotalMb !== undefined && rawGpu.memoryTotalMb !== null
        ? Number(rawGpu.memoryTotalMb)
        : null;
    const memPct = rawGpu.memoryUsagePercent !== undefined && rawGpu.memoryUsagePercent !== null
        ? Number(rawGpu.memoryUsagePercent)
        : (Number.isFinite(memUsed) && Number.isFinite(memTotal) && memTotal > 0
            ? Number(((memUsed / memTotal) * 100).toFixed(1))
            : null);
    const temp = rawGpu.temperatureC !== undefined && rawGpu.temperatureC !== null
        ? Number(rawGpu.temperatureC)
        : null;

    return {
        name: typeof rawGpu.name === 'string' && rawGpu.name.trim() ? rawGpu.name.trim() : 'GPU',
        utilizationPercent: Number.isFinite(util) ? util : null,
        memoryUsedMb: Number.isFinite(memUsed) ? memUsed : null,
        memoryTotalMb: Number.isFinite(memTotal) ? memTotal : null,
        memoryUsagePercent: Number.isFinite(memPct) ? memPct : null,
        temperatureC: Number.isFinite(temp) ? temp : null,
    };
}

function extractMetricsPayload(body) {
    if (!body || typeof body !== 'object') return null;
    const candidate = body.data && typeof body.data === 'object' ? body.data : body;
    const uptimeSec = Number(candidate.uptimeSec);
    const ramUsagePercent = Number(candidate.ramUsagePercent);
    const cpuLoad1m = Number(candidate.cpuLoad1m);
    const avgAppLatencyMs = Number(candidate.avgAppLatencyMs);
    const cpuUsagePercent = candidate.cpuUsagePercent !== undefined && candidate.cpuUsagePercent !== null
        ? Number(candidate.cpuUsagePercent)
        : null;
    const cpuCores = candidate.cpuCores !== undefined && candidate.cpuCores !== null
        ? Number(candidate.cpuCores)
        : null;
    const platform = typeof candidate.platform === 'string' ? candidate.platform : null;
    const hostname = typeof candidate.hostname === 'string' ? candidate.hostname : null;
    const gpu = extractGpuPayload(candidate.gpu);
    const modelsCount = candidate.modelsCount !== undefined && candidate.modelsCount !== null
        ? Number(candidate.modelsCount)
        : null;
    const loadedModels = Array.isArray(candidate.loadedModels) ? candidate.loadedModels : null;

    if (
        !Number.isFinite(uptimeSec) ||
        !Number.isFinite(ramUsagePercent) ||
        !Number.isFinite(cpuLoad1m) ||
        !Number.isFinite(avgAppLatencyMs)
    ) {
        return null;
    }

    return {
        uptimeSec,
        ramUsagePercent,
        cpuLoad1m,
        cpuUsagePercent: Number.isFinite(cpuUsagePercent) ? cpuUsagePercent : null,
        cpuCores: Number.isFinite(cpuCores) ? cpuCores : null,
        platform,
        hostname,
        avgAppLatencyMs,
        ...(gpu ? { gpu } : {}),
        ...(Number.isFinite(modelsCount) ? { modelsCount } : {}),
        ...(loadedModels ? { loadedModels } : {}),
    };
}

async function probeOllamaFallback(node) {
    const startNs = process.hrtime.bigint();
    try {
        const [tagsRes, psRes] = await Promise.all([
            fetch(`${node.url}/api/tags`, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(INTERNAL_REQUEST_TIMEOUT_MS),
            }),
            fetch(`${node.url}/api/ps`, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(INTERNAL_REQUEST_TIMEOUT_MS),
            }).catch(() => null),
        ]);

        const pingMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(1));
        if (!tagsRes.ok) {
            return {
                id: node.id,
                url: node.url,
                type: 'ai',
                status: 'DOWN',
                pingMs: null,
                error: `HTTP ${tagsRes.status}${tagsRes.statusText ? ` ${tagsRes.statusText}` : ''}`,
            };
        }

        const tagsJson = await tagsRes.json();
        if (!Array.isArray(tagsJson?.models)) {
            return {
                id: node.id,
                url: node.url,
                type: 'ai',
                status: 'DOWN',
                pingMs: null,
                error: 'Invalid AI health payload',
            };
        }

        let loadedModels = [];
        if (psRes && psRes.ok) {
            try {
                const psJson = await psRes.json();
                if (Array.isArray(psJson?.models)) {
                    loadedModels = psJson.models
                        .filter((m) => m?.name)
                        .map((m) => ({
                            name: m.name,
                            sizeVramMb: Math.round((Number(m.size_vram) || 0) / (1024 * 1024)),
                        }));
                }
            } catch {
                // Ignore /api/ps parse error
            }
        }

        const totalVramMb = loadedModels.reduce((acc, m) => acc + (m.sizeVramMb || 0), 0);

        return {
            id: node.id,
            url: node.url,
            type: 'ai',
            status: 'UP',
            metricsSource: 'ollama',
            pingMs,
            modelsCount: tagsJson.models.length,
            loadedModels,
            gpu: {
                name: 'Ollama GPU',
                utilizationPercent: null,
                memoryUsedMb: totalVramMb,
                memoryTotalMb: null,
                memoryUsagePercent: null,
                temperatureC: null,
            },
        };
    } catch (err) {
        return {
            id: node.id,
            url: node.url,
            type: 'ai',
            status: 'DOWN',
            pingMs: null,
            error: formatNodeError(err),
        };
    }
}

/**
 * Probes a single node's /internal/metrics endpoint with a 2000ms timeout.
 * For AI nodes, falls back to Ollama /api/tags & /api/ps if /internal/metrics is 404.
 */
async function checkSingleServerNode(node, internalKey, { type = 'backend' } = {}) {
    if (node.configError) {
        return {
            id: node.id,
            url: node.url,
            type,
            status: 'DOWN',
            pingMs: null,
            error: node.configError,
        };
    }

    if (!internalKey) {
        if (type === 'ai') {
            return probeOllamaFallback(node);
        }
        return {
            id: node.id,
            url: node.url,
            type,
            status: 'DOWN',
            pingMs: null,
            error: 'INTERNAL_METRICS_KEY is not configured',
        };
    }

    const targetUrl = `${node.url}/internal/metrics`;
    const startNs = process.hrtime.bigint();

    try {
        const response = await fetch(targetUrl, {
            method: 'GET',
            headers: {
                'x-internal-key': internalKey,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(INTERNAL_REQUEST_TIMEOUT_MS),
        });

        const pingMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(1));

        if (!response.ok) {
            if (type === 'ai' && (response.status === 404 || response.status === 502 || response.status === 503)) {
                return probeOllamaFallback(node);
            }
            return {
                id: node.id,
                url: node.url,
                type,
                status: 'DOWN',
                pingMs: null,
                error: `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
            };
        }

        const json = await response.json();
        const metrics = extractMetricsPayload(json);
        if (!metrics) {
            return {
                id: node.id,
                url: node.url,
                type,
                status: 'DOWN',
                pingMs: null,
                error: 'Invalid metrics payload',
            };
        }

        return {
            id: node.id,
            url: node.url,
            type,
            status: 'UP',
            metricsSource: 'internal',
            pingMs,
            ...metrics,
        };
    } catch (err) {
        return {
            id: node.id,
            url: node.url,
            type,
            status: 'DOWN',
            pingMs: null,
            error: formatNodeError(err),
        };
    }
}

function summarizeServers(list) {
    const up = list.filter((server) => server.status === 'UP').length;
    const total = list.length;
    return {
        total,
        up,
        down: total - up,
    };
}

function mapSettledResults(settled, nodes, type) {
    return settled.map((result, index) => {
        if (result.status === 'fulfilled') {
            return result.value;
        }
        const node = nodes[index];
        return {
            id: node?.id || `${type}-${index + 1}`,
            url: node?.url || null,
            type,
            status: 'DOWN',
            pingMs: null,
            error: formatNodeError(result.reason),
        };
    });
}

/**
 * On-demand fan-out across all configured SERVER_NODES and AI_SERVER_NODES in parallel.
 */
async function getClusterServersHealth() {
    const rawBackendNodes = process.env.SERVER_NODES ?? env.SERVER_NODES ?? '';
    const rawAiNodes = process.env.AI_SERVER_NODES ?? env.AI_SERVER_NODES ?? '';
    const internalKey = (process.env.INTERNAL_METRICS_KEY ?? env.INTERNAL_METRICS_KEY ?? '').trim();

    const backendNodes = parseServerNodes(rawBackendNodes);
    const aiNodes = parseServerNodes(rawAiNodes);

    const [backendSettled, aiSettled] = await Promise.all([
        Promise.allSettled(
            backendNodes.map((node) => checkSingleServerNode(node, internalKey, { type: 'backend' }))
        ),
        Promise.allSettled(
            aiNodes.map((node) => checkSingleServerNode(node, internalKey, { type: 'ai' }))
        ),
    ]);

    const servers = mapSettledResults(backendSettled, backendNodes, 'backend');
    const aiServers = mapSettledResults(aiSettled, aiNodes, 'ai');

    const backendSummary = summarizeServers(servers);
    const aiSummary = summarizeServers(aiServers);
    const total = backendSummary.total + aiSummary.total;
    const up = backendSummary.up + aiSummary.up;

    return {
        checkedAt: new Date().toISOString(),
        summary: {
            total,
            up,
            down: total - up,
        },
        backendSummary,
        aiSummary,
        servers,
        aiServers,
    };
}

module.exports = {
    INTERNAL_REQUEST_TIMEOUT_MS,
    verifyInternalKey,
    parseServerNodes,
    getLocalServerMetrics,
    checkSingleServerNode,
    getClusterServersHealth,
};

