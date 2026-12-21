'use strict';
const crypto = require('crypto');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');
const { sendEmail } = require('../../infrastructure/email/email.service');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const logger = require('../../core/logger');

const OTP_TTL_SECONDS = 300; // 5 minutes
const TOKEN_TTL_SECONDS = 600; // 10 minutes
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

const SensitiveScopes = {
  PAYMENT_SETTINGS_WRITE: 'PAYMENT_SETTINGS_WRITE',
  PAYOUT_SETTINGS_WRITE: 'PAYOUT_SETTINGS_WRITE',
  PAYMENT_CHANNEL_DISABLE: 'PAYMENT_CHANNEL_DISABLE',
  PAYMENT_CHANNEL_FREEZE: 'PAYMENT_CHANNEL_FREEZE',
};

const VALID_SCOPES = new Set(Object.values(SensitiveScopes));

const CHALLENGE_KEY = (challengeId) => `pay:otp:ch:${challengeId}`;
const ACTIVE_CHALLENGE_KEY = (userId, organizerId, scope) => `pay:otp:active:${userId}:${organizerId}:${scope}`;
const COOLDOWN_KEY = (userId, organizerId, scope) => `pay:otp:cd:${userId}:${organizerId}:${scope}`;
const TOKEN_KEY = (tokenHash) => `pay:otp:tok:${tokenHash}`;

// Atomic Lua check-and-consume for OTP challenge (prevents race past MAX_OTP_ATTEMPTS and replay)
const VERIFY_OTP_LUA = `
  local raw = redis.call('GET', KEYS[1])
  if not raw then
    return { 'NOT_FOUND' }
  end
  local data = cjson.decode(raw)
  local nowMs = tonumber(ARGV[1])
  local otpHash = ARGV[2]
  local maxAttempts = tonumber(ARGV[3])
  if data.expiresAtMs and nowMs > tonumber(data.expiresAtMs) then
    redis.call('DEL', KEYS[1])
    return { 'EXPIRED' }
  end
  local attempts = tonumber(data.attempts or 0)
  if attempts >= maxAttempts then
    redis.call('DEL', KEYS[1])
    return { 'MAX_ATTEMPTS' }
  end
  if data.otpHash ~= otpHash then
    data.attempts = attempts + 1
    if data.attempts >= maxAttempts then
      redis.call('DEL', KEYS[1])
      return { 'MAX_ATTEMPTS' }
    end
    local ttl = redis.call('TTL', KEYS[1])
    if ttl < 1 then ttl = 60 end
    redis.call('SET', KEYS[1], cjson.encode(data), 'EX', ttl)
    return { 'WRONG_OTP', tostring(maxAttempts - data.attempts) }
  end
  redis.call('DEL', KEYS[1])
  return { 'OK', raw }
`;

// Atomic single-use token consumption
const CONSUME_TOKEN_LUA = `
  local raw = redis.call('GET', KEYS[1])
  if not raw then
    return nil
  end
  redis.call('DEL', KEYS[1])
  return raw
`;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function maskEmail(email) {
  const str = String(email || '');
  const parts = str.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***@${domain}`;
}

function assertValidScope(scope) {
  if (!VALID_SCOPES.has(scope)) {
    throw new AppError('Phạm vi xác thực bảo mật không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
  }
}

function assertRedisAvailable() {
  if (process.env.NODE_ENV === 'production' && redisClient.isFallback) {
    throw new AppError(
      'Dịch vụ xác thực OTP đang tạm gián đoạn. Vui lòng thử lại sau.',
      503,
      'OTP_STORE_UNAVAILABLE'
    );
  }
}

class SensitiveOtpService {
  async startChallenge({ userId, organizerId, email, scope = SensitiveScopes.PAYMENT_SETTINGS_WRITE }) {
    assertValidScope(scope);
    assertRedisAvailable();
    if (!email) {
      throw new AppError('Tài khoản chưa có email xác minh để nhận mã OTP.', 400, ErrorCodes.INVALID_INPUT);
    }

    const cooldownKey = COOLDOWN_KEY(userId, organizerId, scope);
    const cooldownSet = await redisClient.set(cooldownKey, '1', { NX: true, EX: RESEND_COOLDOWN_SECONDS });
    if (!cooldownSet) {
      const ttl = await redisClient.ttl(cooldownKey).catch(() => RESEND_COOLDOWN_SECONDS);
      throw new AppError(
        `Vui lòng đợi ${Math.max(1, Number(ttl || RESEND_COOLDOWN_SECONDS))} giây trước khi yêu cầu gửi lại mã OTP.`,
        429,
        ErrorCodes.RATE_LIMIT_EXCEEDED
      );
    }

    // Invalidate any prior active challenge for this (userId, organizerId, scope)
    const activeKey = ACTIVE_CHALLENGE_KEY(userId, organizerId, scope);
    const prevChallengeId = await redisClient.get(activeKey);
    if (prevChallengeId) {
      await redisClient.del(CHALLENGE_KEY(prevChallengeId)).catch(() => {});
    }

    const challengeId = crypto.randomBytes(24).toString('hex');
    const otp = String(crypto.randomInt(100000, 1000000));
    const expiresAtMs = Date.now() + OTP_TTL_SECONDS * 1000;

    const record = {
      userId: String(userId),
      organizerId: String(organizerId),
      scope,
      otpHash: sha256(otp),
      attempts: 0,
      expiresAtMs,
    };

    await redisClient.set(CHALLENGE_KEY(challengeId), JSON.stringify(record), { EX: OTP_TTL_SECONDS });
    await redisClient.set(activeKey, challengeId, { EX: OTP_TTL_SECONDS });

    try {
      await sendEmail({
        email,
        subject: '[EventHub] Mã OTP xác thực thay đổi Cài đặt thanh toán',
        message: `Mã OTP xác thực của bạn là: ${otp}. Mã có hiệu lực trong 5 phút. Tuyệt đối không chia sẻ mã này cho bất kỳ ai.`,
        html: `
          <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
            <p>Bạn đang thực hiện thay đổi nhạy cảm trên <strong>Cài đặt thanh toán EventHub</strong>.</p>
            <p>Mã OTP xác thực của bạn là:</p>
            <p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#b45309">${otp}</p>
            <p>Mã có hiệu lực trong 5 phút và chỉ dùng một lần. Nếu không phải bạn thực hiện, vui lòng bỏ qua và đổi mật khẩu ngay.</p>
          </div>
        `,
      });
    } catch (err) {
      await redisClient.del(CHALLENGE_KEY(challengeId)).catch(() => {});
      await redisClient.del(activeKey).catch(() => {});
      await redisClient.del(cooldownKey).catch(() => {});
      logger.error('[SensitiveOtpService] Failed to send OTP email:', err.message);
      throw new AppError('Không thể gửi email OTP xác thực. Vui lòng thử lại sau.', 503, 'OTP_DELIVERY_FAILED');
    }

    return {
      challengeId,
      scope,
      expiresAt: new Date(expiresAtMs).toISOString(),
      email: maskEmail(email),
    };
  }

  async verifyChallenge({ userId, organizerId, challengeId, otp, scope = SensitiveScopes.PAYMENT_SETTINGS_WRITE }) {
    assertValidScope(scope);
    assertRedisAvailable();
    if (!challengeId || !otp) {
      throw new AppError('Thiếu challengeId hoặc mã OTP.', 400, ErrorCodes.INVALID_INPUT);
    }

    const key = CHALLENGE_KEY(challengeId);
    const otpHash = sha256(String(otp).trim());
    let result;

    try {
      result = await redisClient.eval(VERIFY_OTP_LUA, {
        keys: [key],
        arguments: [String(Date.now()), otpHash, String(MAX_OTP_ATTEMPTS)],
      });
    } catch {
      result = null;
    }

    if (!Array.isArray(result)) {
      // Fallback for in-memory engine if cjson or Lua eval isn't supported
      const raw = await redisClient.get(key);
      if (!raw) {
        result = ['NOT_FOUND'];
      } else {
        const parsed = JSON.parse(raw);
        if (Date.now() > Number(parsed.expiresAtMs)) {
          await redisClient.del(key);
          result = ['EXPIRED'];
        } else if (Number(parsed.attempts || 0) >= MAX_OTP_ATTEMPTS) {
          await redisClient.del(key);
          result = ['MAX_ATTEMPTS'];
        } else if (parsed.otpHash !== otpHash) {
          parsed.attempts = Number(parsed.attempts || 0) + 1;
          if (parsed.attempts >= MAX_OTP_ATTEMPTS) {
            await redisClient.del(key);
            result = ['MAX_ATTEMPTS'];
          } else {
            await redisClient.set(key, JSON.stringify(parsed), { EX: OTP_TTL_SECONDS });
            result = ['WRONG_OTP', String(MAX_OTP_ATTEMPTS - parsed.attempts)];
          }
        } else {
          await redisClient.del(key);
          result = ['OK', raw];
        }
      }
    }

    const status = Array.isArray(result) ? result[0] : null;
    if (status === 'NOT_FOUND' || status === 'EXPIRED') {
      throw new AppError('Mã OTP không tồn tại hoặc đã hết hạn.', 400, ErrorCodes.AUTH_INVALID_TOKEN);
    }
    if (status === 'MAX_ATTEMPTS') {
      throw new AppError('Bạn đã nhập sai mã OTP quá số lần cho phép. Vui lòng yêu cầu mã mới.', 400, ErrorCodes.AUTH_INVALID_TOKEN);
    }
    if (status === 'WRONG_OTP') {
      throw new AppError(`Mã OTP không chính xác (còn ${result[1]} lần thử).`, 400, ErrorCodes.AUTH_INVALID_TOKEN);
    }
    if (status !== 'OK' || !result[1]) {
      throw new AppError('Không thể xác thực mã OTP.', 400, ErrorCodes.AUTH_INVALID_TOKEN);
    }

    const challenge = JSON.parse(result[1]);
    if (
      String(challenge.userId) !== String(userId) ||
      String(challenge.organizerId) !== String(organizerId) ||
      challenge.scope !== scope
    ) {
      throw new AppError('Mã OTP không hợp lệ cho tài khoản hoặc thao tác này.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }

    await redisClient.del(ACTIVE_CHALLENGE_KEY(userId, organizerId, scope)).catch(() => {});

    const sensitiveToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256(sensitiveToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_SECONDS * 1000).toISOString();

    await redisClient.set(
      TOKEN_KEY(tokenHash),
      JSON.stringify({
        userId: String(userId),
        organizerId: String(organizerId),
        scope,
        expiresAt,
      }),
      { EX: TOKEN_TTL_SECONDS }
    );

    return {
      sensitiveToken,
      scope,
      expiresAt,
    };
  }

  /**
   * Atomically consumes a one-time sensitive token and verifies exact userId, organizerId, and scope.
   */
  async consumeSensitiveToken({ token, userId, organizerId, expectedScope }) {
    assertValidScope(expectedScope);
    assertRedisAvailable();

    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      throw new AppError(
        'Thao tác nhạy cảm yêu cầu xác thực OTP (thiếu X-Organizer-Sensitive-Token).',
        403,
        'SENSITIVE_OTP_REQUIRED'
      );
    }

    const key = TOKEN_KEY(sha256(cleanToken));
    let raw = null;
    try {
      raw = await redisClient.eval(CONSUME_TOKEN_LUA, { keys: [key], arguments: [] });
    } catch {
      raw = null;
    }
    if (!raw) {
      raw = await redisClient.get(key);
      if (raw) await redisClient.del(key);
    }

    if (!raw) {
      throw new AppError(
        'Phiên xác thực OTP không hợp lệ, đã được sử dụng hoặc đã hết hạn. Vui lòng xác thực OTP lại.',
        403,
        'SENSITIVE_TOKEN_INVALID'
      );
    }

    const parsed = JSON.parse(raw);
    if (
      String(parsed.userId) !== String(userId) ||
      String(parsed.organizerId) !== String(organizerId) ||
      parsed.scope !== expectedScope
    ) {
      throw new AppError(
        'Token xác thực không khớp với nhà tổ chức hoặc loại thao tác đang thực hiện.',
        403,
        'SENSITIVE_TOKEN_SCOPE_MISMATCH'
      );
    }

    return true;
  }
}

module.exports = new SensitiveOtpService();
module.exports.SensitiveScopes = SensitiveScopes;
