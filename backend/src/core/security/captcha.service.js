const crypto = require('crypto');
const logger = require('../logger');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_REPLAY_TTL_SEC = 300; // 5 minutes replay protection

const TEST_DUMMY_TOKENS = new Set([
  'XXXX.DUMMY.TOKEN.XXXX',
  '1x00000000000000000000AA',
  '3x00000000000000000000FF',
  'VALID_CAPTCHA_TOKEN',
]);

function isTestDummyToken(token) {
  if (!token) return false;
  return (
    TEST_DUMMY_TOKENS.has(token) ||
    token.startsWith('XXXX.DUMMY.TOKEN') ||
    token.startsWith('test_')
  );
}

function isCloudflareTestSecret(secretKey) {
  return (
    secretKey.startsWith('1x00000000000000000000') ||
    secretKey.startsWith('2x00000000000000000000') ||
    secretKey.startsWith('3x00000000000000000000')
  );
}

function isPublicIp(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (
    !trimmed ||
    trimmed === 'unknown' ||
    trimmed === '::1' ||
    trimmed === '127.0.0.1' ||
    trimmed === 'localhost' ||
    trimmed.startsWith('Localhost')
  ) {
    return false;
  }
  return true;
}

class CaptchaService {
  /**
   * Expose safe public Turnstile configuration for the frontend
   */
  getPublicConfig() {
    const secretKey = (process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY || '').trim();
    const siteKey = (
      process.env.CLOUDFLARE_TURNSTILE_SITE_KEY ||
      process.env.VITE_TURNSTILE_SITE_KEY ||
      ''
    ).trim() || null;

    return {
      configured: Boolean(secretKey && siteKey),
      secretConfigured: Boolean(secretKey),
      siteKey,
    };
  }

  /**
   * Verify Cloudflare Turnstile token
   * Validates:
   * - token presence & single-use replay protection via Redis (for real tokens)
   * - Cloudflare siteverify success
   * - hostname (when TURNSTILE_ALLOWED_HOSTNAMES is configured)
   * - action (when expectedAction is specified and returned by Cloudflare)
   */
  async verifyTurnstileToken(token, remoteIp = null, options = {}) {
    if (!token || typeof token !== 'string' || !token.trim()) {
      return { success: false, reason: 'TOKEN_MISSING' };
    }

    const trimmedToken = token.trim();
    const { expectedAction = null } = options;
    const secretKey = (process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY || '').trim();

    // Unconfigured or automated test mode: accept Cloudflare test dummy tokens
    // Never store dummy tokens in Redis replay cache so repeated tests do not collide
    if (!secretKey || process.env.NODE_ENV === 'test') {
      if (
        isTestDummyToken(trimmedToken) ||
        (process.env.NODE_ENV !== 'production' && trimmedToken.length > 5)
      ) {
        return { success: true, testMode: true };
      }
      return { success: false, reason: 'INVALID_TEST_TOKEN' };
    }

    // Real secret key configured, but frontend sent a dummy test token
    if (isTestDummyToken(trimmedToken) && !isCloudflareTestSecret(secretKey)) {
      logger.warn(
        '[CAPTCHA] Received dummy test token while real CLOUDFLARE_TURNSTILE_SECRET_KEY is configured — check VITE_TURNSTILE_SITE_KEY / CLOUDFLARE_TURNSTILE_SITE_KEY on frontend/backend'
      );
      return { success: false, reason: 'SITE_KEY_MISMATCH' };
    }

    // Replay check (prevent reusing the same Turnstile token)
    const tokenHash = crypto.createHash('sha256').update(trimmedToken).digest('hex');
    const replayKey = `captcha:used:${tokenHash}`;
    if (redisClient.isOpen && process.env.NODE_ENV !== 'test') {
      const alreadyUsed = await redisClient.get(replayKey).catch(() => null);
      if (alreadyUsed) {
        return { success: false, reason: 'TOKEN_ALREADY_USED' };
      }
    }

    try {
      const formData = new URLSearchParams();
      formData.append('secret', secretKey);
      formData.append('response', trimmedToken);
      if (isPublicIp(remoteIp)) {
        formData.append('remoteip', remoteIp.trim());
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const resp = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData.toString(),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeoutId));

      if (!resp.ok) {
        logger.warn(`[CAPTCHA] Cloudflare siteverify HTTP ${resp.status}`);
        return { success: false, reason: 'VERIFICATION_SERVICE_UNAVAILABLE' };
      }

      const data = await resp.json();
      if (!data?.success) {
        logger.warn(
          `[CAPTCHA] Cloudflare siteverify failed: errorCodes=${JSON.stringify(
            data?.['error-codes'] || []
          )} hostname=${data?.hostname || 'unknown'} action=${data?.action || 'unknown'}`
        );
        return {
          success: false,
          reason: 'CAPTCHA_FAILED',
          errorCodes: data?.['error-codes'] || [],
          data,
        };
      }

      // Hostname verification when configured
      const allowedHostnamesRaw = process.env.TURNSTILE_ALLOWED_HOSTNAMES;
      if (allowedHostnamesRaw && data.hostname) {
        const allowed = allowedHostnamesRaw
          .split(',')
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean);
        if (allowed.length > 0 && !allowed.includes(String(data.hostname).toLowerCase())) {
          logger.warn(`[CAPTCHA] Hostname mismatch: got=${data.hostname}`);
          return { success: false, reason: 'HOSTNAME_MISMATCH', data };
        }
      }

      // Action verification when expectedAction is set and Cloudflare returns an action
      if (expectedAction && data.action && String(data.action) !== String(expectedAction)) {
        logger.warn(`[CAPTCHA] Action mismatch: expected=${expectedAction} got=${data.action}`);
        return { success: false, reason: 'ACTION_MISMATCH', data };
      }

      // Mark token as used to prevent replay
      if (redisClient.isOpen) {
        await redisClient.set(replayKey, '1', { EX: TOKEN_REPLAY_TTL_SEC }).catch(() => {});
      }

      return { success: true, data };
    } catch (err) {
      logger.error('[CAPTCHA] Verification error:', err.message);
      return { success: false, reason: 'VERIFICATION_SERVICE_UNAVAILABLE' };
    }
  }
}

module.exports = new CaptchaService();
