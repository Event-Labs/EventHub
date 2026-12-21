'use strict';
const { HttpsProxyAgent } = require('https-proxy-agent');
const axios = require('axios');
const AppError = require('../../core/errors/AppError');
const { ErrorCategories } = require('./payosErrorClassifier');

const POSITIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 15 * 1000;
const EGRESS_PROBE_TIMEOUT_MS = Math.max(1500, Number(process.env.PAYOS_IP_PROBE_TIMEOUT_MS || 3500));

let cachedProxyUrl = null;
let cachedProxyAgent = null;
let lastVerifiedCache = null; // { key, ok, actualIp, expectedIp, mode, verifiedAt, errorCode, message, expiresAt }
let inflightProbe = null;

function getEgressConfig() {
  const expectedIp = String(process.env.PAYOS_EXPECTED_EGRESS_IP || '').trim();
  const proxyUrl = String(process.env.PAYOS_STATIC_PROXY_URL || '').trim();
  const rawMode = String(process.env.PAYOS_EGRESS_MODE || 'auto').trim().toLowerCase();

  let mode = 'UNCONFIGURED';
  if (proxyUrl && expectedIp) {
    mode = 'STATIC_PROXY';
  } else if (rawMode === 'direct_nat' && expectedIp) {
    mode = 'DIRECT_NAT';
  }

  return { expectedIp, proxyUrl, rawMode, mode };
}

function getProxyAgent(proxyUrl) {
  if (!proxyUrl) return undefined;
  if (cachedProxyAgent && cachedProxyUrl === proxyUrl) {
    return cachedProxyAgent;
  }
  cachedProxyUrl = proxyUrl;
  cachedProxyAgent = new HttpsProxyAgent(proxyUrl, { keepAlive: true });
  return cachedProxyAgent;
}

function resetEgressCache() {
  lastVerifiedCache = null;
  inflightProbe = null;
}

function buildConfigKey(cfg) {
  return `${cfg.mode}|${cfg.proxyUrl}|${cfg.expectedIp}`;
}

async function probeOutboundIp(cfg) {
  const agent = cfg.mode === 'STATIC_PROXY' ? getProxyAgent(cfg.proxyUrl) : undefined;
  const response = await axios.get('https://api.ipify.org?format=json', {
    httpsAgent: agent,
    proxy: false,
    timeout: EGRESS_PROBE_TIMEOUT_MS,
    validateStatus: () => true,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new AppError(
      `Không thể kiểm tra IP đầu ra cố định qua gateway (HTTP ${response.status}).`,
      503,
      ErrorCategories.PAYOUT_EGRESS_UNAVAILABLE
    );
  }

  const ip = typeof response.data === 'string'
    ? response.data.trim()
    : String(response.data?.ip || '').trim();

  if (!ip) {
    throw new AppError(
      'Không nhận được địa chỉ IP đầu ra hợp lệ từ dịch vụ kiểm tra.',
      503,
      ErrorCategories.PAYOUT_EGRESS_UNAVAILABLE
    );
  }

  return ip;
}

async function verifyEgressIp({ forceRefresh = false } = {}) {
  const cfg = getEgressConfig();
  const configKey = buildConfigKey(cfg);

  if (cfg.mode === 'UNCONFIGURED') {
    return {
      ok: false,
      mode: 'UNCONFIGURED',
      expectedIp: cfg.expectedIp || null,
      actualIp: null,
      proxyConfigured: Boolean(cfg.proxyUrl),
      gatewayAvailable: false,
      ipVerified: false,
      verifiedAt: null,
      errorCode: ErrorCategories.PAYOUT_EGRESS_NOT_CONFIGURED,
      message: 'Chưa cấu hình đầy đủ Static Egress IP hoặc Forward Proxy cho kênh chi tiền (PAYOS_EXPECTED_EGRESS_IP / PAYOS_STATIC_PROXY_URL).',
    };
  }

  if (!forceRefresh && lastVerifiedCache && lastVerifiedCache.key === configKey && Date.now() < lastVerifiedCache.expiresAt) {
    return lastVerifiedCache.result;
  }

  if (inflightProbe) {
    return inflightProbe;
  }

  inflightProbe = (async () => {
    try {
      const actualIp = await probeOutboundIp(cfg);
      if (actualIp !== cfg.expectedIp) {
        const result = {
          ok: false,
          mode: cfg.mode,
          expectedIp: cfg.expectedIp,
          actualIp,
          proxyConfigured: Boolean(cfg.proxyUrl),
          gatewayAvailable: true,
          ipVerified: false,
          verifiedAt: new Date().toISOString(),
          errorCode: ErrorCategories.PAYOUT_EGRESS_IP_MISMATCH,
          message: `IP đầu ra thực tế (${actualIp}) không khớp IP tĩnh đã cấu hình (${cfg.expectedIp}).`,
        };
        lastVerifiedCache = { key: configKey, result, expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS };
        return result;
      }

      const result = {
        ok: true,
        mode: cfg.mode,
        expectedIp: cfg.expectedIp,
        actualIp,
        proxyConfigured: Boolean(cfg.proxyUrl),
        gatewayAvailable: true,
        ipVerified: true,
        verifiedAt: new Date().toISOString(),
        errorCode: null,
        message: 'Static Egress IP đã được xác minh khớp với cấu hình hệ thống.',
      };
      lastVerifiedCache = { key: configKey, result, expiresAt: Date.now() + POSITIVE_CACHE_TTL_MS };
      return result;
    } catch (err) {
      const errorCode = err?.errorCode || ErrorCategories.PAYOUT_EGRESS_UNAVAILABLE;
      const result = {
        ok: false,
        mode: cfg.mode,
        expectedIp: cfg.expectedIp,
        actualIp: null,
        proxyConfigured: Boolean(cfg.proxyUrl),
        gatewayAvailable: false,
        ipVerified: false,
        verifiedAt: null,
        errorCode,
        message: err?.message || 'Gateway IP đầu ra cố định hiện không khả dụng.',
      };
      lastVerifiedCache = { key: configKey, result, expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS };
      return result;
    } finally {
      inflightProbe = null;
    }
  })();

  return inflightProbe;
}

async function assertEgressIp(options = {}) {
  const status = await verifyEgressIp(options);
  if (!status.ok) {
    const httpCode = status.errorCode === ErrorCategories.PAYOUT_EGRESS_IP_MISMATCH ? 502 : 503;
    throw new AppError(status.message, httpCode, status.errorCode, {
      expected_egress_ip: status.expectedIp,
      actual_outbound_ip: status.actualIp,
      mode: status.mode,
    });
  }
  return status;
}

function payoutAxiosConfig({ timeoutMs = 15000 } = {}) {
  const cfg = getEgressConfig();
  if (cfg.mode === 'UNCONFIGURED') {
    throw new AppError(
      'Không thể gửi yêu cầu chi tiền khi chưa cấu hình Static Egress IP hợp lệ.',
      503,
      ErrorCategories.PAYOUT_EGRESS_NOT_CONFIGURED
    );
  }
  const httpsAgent = cfg.mode === 'STATIC_PROXY' ? getProxyAgent(cfg.proxyUrl) : undefined;
  return {
    httpsAgent,
    proxy: false,
    timeout: timeoutMs,
  };
}

function getOutboundDispatcher() {
  const cfg = getEgressConfig();
  if (cfg.mode === 'STATIC_PROXY' && cfg.proxyUrl) {
    return getProxyAgent(cfg.proxyUrl);
  }
  return null;
}

function getCachedEgressStatus() {
  const cfg = getEgressConfig();
  const configKey = buildConfigKey(cfg);

  if (cfg.mode === 'UNCONFIGURED') {
    return {
      ok: false,
      checking: false,
      mode: 'UNCONFIGURED',
      expectedIp: cfg.expectedIp || null,
      actualIp: null,
      proxyConfigured: Boolean(cfg.proxyUrl),
      gatewayAvailable: false,
      ipVerified: false,
      verifiedAt: null,
      errorCode: ErrorCategories.PAYOUT_EGRESS_NOT_CONFIGURED,
      message: 'Chưa cấu hình đầy đủ Static Egress IP hoặc Forward Proxy cho kênh chi tiền (PAYOS_EXPECTED_EGRESS_IP / PAYOS_STATIC_PROXY_URL).',
    };
  }

  if (lastVerifiedCache && lastVerifiedCache.key === configKey && Date.now() < lastVerifiedCache.expiresAt) {
    return lastVerifiedCache.result;
  }

  return {
    ok: false,
    checking: true,
    mode: cfg.mode,
    expectedIp: cfg.expectedIp,
    actualIp: null,
    proxyConfigured: Boolean(cfg.proxyUrl),
    gatewayAvailable: null,
    ipVerified: false,
    verifiedAt: null,
    errorCode: null,
    message: 'Đang kiểm tra trạng thái Static Egress IP trong nền...',
  };
}

function triggerBackgroundEgressCheck() {
  verifyEgressIp({ forceRefresh: false }).catch(() => {});
}

module.exports = {
  getEgressConfig,
  verifyEgressIp,
  getCachedEgressStatus,
  triggerBackgroundEgressCheck,
  assertEgressIp,
  payoutAxiosConfig,
  getOutboundDispatcher,
  resetEgressCache,
};
