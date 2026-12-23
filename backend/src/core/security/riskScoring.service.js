const { client: redisClient } = require('../../infrastructure/redis/redis.client');
const { logSecurityEvent, SecurityActions } = require('./securityLogger');
const captchaService = require('./captcha.service');
const db = require('../../infrastructure/database/db.client');
const AppError = require('../errors/AppError');
const ErrorCodes = require('../errors/errorCodes');
const logger = require('../logger');

const RISK_THRESHOLDS = {
  NORMAL_MAX: 49,
  CHALLENGE_MIN: 50,
  CHALLENGE_MAX: 69,
  BLOCK_MIN: 70,
};

const RISK_DECISIONS = {
  ALLOW: 'ALLOW',
  CHALLENGE: 'CHALLENGE',
  BLOCK: 'BLOCK',
};

function sanitizeDeviceId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128 || !/^[a-zA-Z0-9_.:-]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

class RiskScoringService {
  /**
   * Track hold creation event and compute current risk score using windowed counters.
   * Decisions:
   * - ALLOW (< 50)
   * - CHALLENGE (50 - 69): require Cloudflare Turnstile verification
   * - BLOCK (>= 70): reject request with logged reasons
   */
  async recordHoldCreation(userId, eventId, { ip, userAgent, deviceId, captchaToken = null, isUpdate = false, authUser = null }) {
    if (!userId) return { riskScore: 0, level: 'LOW', decision: RISK_DECISIONS.ALLOW, reasons: [] };

    const safeDeviceId = sanitizeDeviceId(deviceId);
    const now = Date.now();

    let score = 0;
    const reasons = [];

    try {
      // 1. Hold creations in 10-minute window (only increment for NEW hold sessions, not legitimate updates)
      const creationsKey = `risk:creations:${userId}`;
      let creationCount = 0;
      if (!isUpdate) {
        creationCount = await redisClient.incr(creationsKey);
        if (creationCount === 1) {
          await redisClient.expire(creationsKey, 600);
        }
      } else {
        const raw = await redisClient.get(creationsKey);
        creationCount = raw ? parseInt(raw, 10) : 0;
      }

      if (creationCount >= 5) {
        score += 30;
        reasons.push(`RAPID_HOLD_CREATIONS_10M:${creationCount}`);
      } else if (creationCount >= 3) {
        score += 15;
        reasons.push(`ELEVATED_HOLD_CREATIONS_10M:${creationCount}`);
      }

      // 2. Windowed hold cancellations (30-minute window - NEVER reset on new hold creation!)
      const cancelsKey = `risk:cancels:${userId}`;
      const rawCancels = await redisClient.get(cancelsKey);
      const cancelCount = rawCancels ? parseInt(rawCancels, 10) : 0;
      if (cancelCount >= 5) {
        score += 35;
        reasons.push(`HIGH_HOLD_CANCELLATIONS_30M:${cancelCount}`);
      } else if (cancelCount >= 3) {
        score += 20;
        reasons.push(`HOLD_CANCELLATIONS_30M:${cancelCount}`);
      }

      // 3. Repeated create+cancel churn in window
      if (creationCount + cancelCount >= 8) {
        score += 15;
        reasons.push(`BOOKING_CHURN:${creationCount}+${cancelCount}`);
      }

      // 4. Multi-account / device relationship (secondary signal; client deviceId is untrusted hint)
      if (safeDeviceId) {
        const devAccountsKey = `risk:dev_users:${safeDeviceId}`;
        if (typeof redisClient.sAdd === 'function') {
          await redisClient.sAdd(devAccountsKey, String(userId));
          await redisClient.expire?.(devAccountsKey, 86400);
          const devAccounts = await redisClient.sMembers(devAccountsKey);
          if (devAccounts.length >= 3) {
            score += 25;
            reasons.push(`SHARED_DEVICE_ACCOUNTS:${devAccounts.length}`);
          }
        }
      }

      // 5. Secondary IP multi-account signal (bounded so shared NAT/office networks aren't permanently blocked)
      if (ip) {
        const ipAccountsKey = `risk:ip_users:${ip}`;
        if (typeof redisClient.sAdd === 'function') {
          await redisClient.sAdd(ipAccountsKey, String(userId));
          await redisClient.expire?.(ipAccountsKey, 3600);
          const ipAccounts = await redisClient.sMembers(ipAccountsKey);
          if (ipAccounts.length >= 8) {
            score += 15;
            reasons.push(`HIGH_IP_ACCOUNT_DENSITY:${ipAccounts.length}`);
          }
        }
      }

      // 6. Account verification / age in database (reuse authUser from protect middleware when available)
      let accountRow = authUser && authUser.created_at !== undefined ? authUser : null;
      if (!accountRow) {
        const userRes = await db.query(
          'SELECT email_verified, created_at FROM users WHERE id = $1 LIMIT 1',
          [userId]
        );
        accountRow = userRes.rows[0] || null;
      }
      if (accountRow) {
        const { email_verified, created_at } = accountRow;
        const accountAgeDays = (now - new Date(created_at).getTime()) / (1000 * 3600 * 24);
        if (!email_verified && accountAgeDays < 1) {
          score += 15;
          reasons.push('UNVERIFIED_NEW_ACCOUNT');
        }
      }

      // Evaluate risk thresholds
      if (score >= RISK_THRESHOLDS.BLOCK_MIN) {
        await logSecurityEvent({
          userId,
          eventId,
          action: SecurityActions.HIGH_RISK_HOLD_BLOCKED,
          riskScore: score,
          ipAddress: ip,
          userAgent,
          deviceId: safeDeviceId,
          details: { creationCount, cancelCount, score, decision: RISK_DECISIONS.BLOCK, reasons },
        });

        throw new AppError(
          'Hệ thống phát hiện hoạt động bất thường từ tài khoản của bạn. Vui lòng thử lại sau ít phút.',
          429,
          ErrorCodes.RATE_LIMIT_EXCEEDED,
          { decision: RISK_DECISIONS.BLOCK, riskScore: score, reasons }
        );
      }

      if (score >= RISK_THRESHOLDS.CHALLENGE_MIN) {
        const verification = await captchaService.verifyTurnstileToken(captchaToken, ip, {
          expectedAction: 'hold_seats',
        });
        if (!verification.success) {
          await logSecurityEvent({
            userId,
            eventId,
            action: SecurityActions.CHALLENGE_TRIGGERED || 'CHALLENGE_TRIGGERED',
            riskScore: score,
            ipAddress: ip,
            userAgent,
            deviceId: safeDeviceId,
            details: {
              creationCount,
              cancelCount,
              score,
              decision: RISK_DECISIONS.CHALLENGE,
              reasons,
              captchaReason: verification.reason,
            },
          });

          const isCloudflareDown = verification.reason === 'VERIFICATION_SERVICE_UNAVAILABLE';
          throw new AppError(
            isCloudflareDown
              ? 'Dịch vụ xác thực CAPTCHA tạm thời gián đoạn. Vui lòng thử lại sau giây lát.'
              : 'Vui lòng xác thực CAPTCHA để tiếp tục giữ vé.',
            isCloudflareDown ? 503 : 403,
            ErrorCodes.CAPTCHA_REQUIRED,
            {
              requireCaptcha: !isCloudflareDown,
              decision: RISK_DECISIONS.CHALLENGE,
              riskScore: score,
              reasons,
              captchaReason: verification.reason,
              turnstileSiteKey: captchaService.getPublicConfig().siteKey,
            }
          );
        }

        return { riskScore: score, level: 'MEDIUM', decision: RISK_DECISIONS.CHALLENGE, reasons };
      }

      return { riskScore: score, level: 'LOW', decision: RISK_DECISIONS.ALLOW, reasons };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error('[RISK_SCORING] Error checking creation risk:', err.message);
      return { riskScore: 0, level: 'LOW', decision: RISK_DECISIONS.ALLOW, reasons: [] };
    }
  }

  /**
   * Track hold cancellation event (windowed 30m counter, never reset on new hold)
   */
  async recordHoldCancellation(userId, eventId, { ip, userAgent, deviceId }) {
    if (!userId) return;

    const safeDeviceId = sanitizeDeviceId(deviceId);
    try {
      const cancelsKey = `risk:cancels:${userId}`;
      const cancelCount = await redisClient.incr(cancelsKey);
      if (cancelCount === 1) {
        await redisClient.expire(cancelsKey, 1800); // 30 mins window
      }

      let score = 0;
      if (cancelCount >= 5) {
        score += 35;
      } else if (cancelCount >= 3) {
        score += 20;
      }

      await logSecurityEvent({
        userId,
        eventId,
        action: SecurityActions.CANCEL_HOLD,
        riskScore: score,
        ipAddress: ip,
        userAgent,
        deviceId: safeDeviceId,
        details: { cancelCount, score },
      });
    } catch (err) {
      logger.error('[RISK_SCORING] Error recording hold cancellation:', err.message);
    }
  }

  /**
   * Track hold expiration event
   */
  async recordHoldExpired(userId, eventId) {
    if (!userId) return;
    try {
      await logSecurityEvent({
        userId,
        eventId,
        action: SecurityActions.EXPIRE_HOLD,
        riskScore: 10,
        details: { reason: 'HOLD_TIME_EXPIRED' },
      });
    } catch (err) {
      logger.error('[RISK_SCORING] Error recording hold expiration:', err.message);
    }
  }
}

module.exports = new RiskScoringService();
