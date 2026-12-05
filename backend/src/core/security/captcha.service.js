const crypto = require('crypto');
const logger = require('../logger');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_REPLAY_TTL_SEC = 300; // 5 minutes replay protection

class CaptchaService {
  /**
   * Verify Cloudflare Turnstile token
   * Validates:
   * - token presence & single-use replay protection via Redis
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
    const secretKey = process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;

    // Replay check (prevent reusing the same Turnstile token)
    const tokenHash = crypto.createHash('sha256').update(trimmedToken).digest('hex');
    const replayKey = `captcha:used:${tokenHash}`;
    if (redisClient.isOpen && process.env.NODE_ENV !== 'test') {
      const alreadyUsed = await redisClient.get(replayKey).catch(() => null);
      if (alreadyUsed) {
        return { success: false, reason: 'TOKEN_ALREADY_USED' };
      }
    }

    // In testing or development without secret key, accept Cloudflare dummy test tokens
    if (!secretKey || process.env.NODE_ENV === 'test') {
      if (
        trimmedToken === '1x00000000000000000000AA' ||
        trimmedToken.startsWith('test_') ||
        trimmedToken === 'VALID_CAPTCHA_TOKEN' ||
        (process.env.NODE_ENV !== 'production' && trimmedToken.length > 5)
      ) {
        if (redisClient.isOpen && process.env.NODE_ENV !== 'test') {
          await redisClient.set(replayKey, '1', { EX: TOKEN_REPLAY_TTL_SEC }).catch(() => {});
        }
        return { success: true, testMode: true };
      }
      return { success: false, reason: 'INVALID_TEST_TOKEN' };
    }

    try {
      const formData = new URLSearchParams();
      formData.append('secret', secretKey);
      formData.append('response', trimmedToken);
      if (remoteIp) formData.append('remoteip', remoteIp);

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
