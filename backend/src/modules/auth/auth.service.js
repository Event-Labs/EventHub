const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const authRepository = require('./auth.repository');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const logger = require('../../core/logger');
const { sendEmail } = require('../../infrastructure/email/email.service');
const { OAuth2Client } = require('google-auth-library');
const { resolveEmailClientBaseUrl } = require('../operations/staffInvitationEmail.template');

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const ADMIN_LOGIN_OTP_KEY = 'admin_login_otp';
const OTP_EXPIRES_SECONDS = 5 * 60;

function maskEmail(email) {
    const [name = '', domain = ''] = String(email || '').split('@');
    if (!domain) return email;
    const visible = name.slice(0, 2);
    return `${visible}${'*'.repeat(Math.max(name.length - visible.length, 3))}@${domain}`;
}

function generateOtp() {
    return String(crypto.randomInt(100000, 1000000));
}

function normalizeRole(role) {
    return String(role || '').toUpperCase();
}

function isAdminRole(role) {
    return ['ADMIN', 'SUPER_ADMIN'].includes(normalizeRole(role));
}

function cleanHeaderValue(value) {
    return String(value || '').replace(/^"|"$/g, '').trim();
}

function getDeviceName(deviceInfo) {
    const ua = String(deviceInfo?.userAgent || deviceInfo || '');
    const platformHint = cleanHeaderValue(deviceInfo?.platform);
    const browserHints = String(deviceInfo?.browserHints || '');
    if (!ua && !platformHint && !browserHints) return 'Thiết bị không xác định';

    const os = /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/i.test(ua)
            ? 'macOS'
            : /Android/i.test(ua)
                ? 'Android'
                : /iPhone|iPad|iPod/i.test(ua)
                    ? 'iOS'
                    : /Linux/i.test(ua)
                        ? 'Linux'
                        : platformHint || 'Hệ điều hành không xác định';

    let browser = 'Trình duyệt không xác định';
    if (/Edg\//i.test(ua) || /Microsoft Edge|Edge/i.test(browserHints)) {
        browser = 'Microsoft Edge';
    } else if (/OPR\//i.test(ua)) {
        browser = 'Opera';
    } else if (/Chrome\//i.test(ua) || /Chromium|Google Chrome/i.test(browserHints)) {
        browser = 'Chrome';
    } else if (/Firefox\//i.test(ua)) {
        browser = 'Firefox';
    } else if (/Safari\//i.test(ua)) {
        browser = 'Safari';
    }

    return `${browser} trên ${os}`;
}

class AuthService {
    async resolveEffectiveRoles(user, roles) {
        if (!roles.includes('STAFF')) {
            return { roles, staffEventIds: [] };
        }

        const operationsRepository = require('../operations/operations.repository');
        const staffEventIds = await operationsRepository.getStaffEventIds(user.id);
        if (staffEventIds.length > 0) {
            return { roles, staffEventIds };
        }

        // Clean up expired or revoked STAFF role from database
        try {
            await authRepository.removeRole(user.id, 'STAFF');
        } catch (err) {
            logger.warn(`Failed to remove expired STAFF role for user ${user.id}:`, err);
        }

        let nextRoles = roles.filter((role) => role !== 'STAFF');
        if (nextRoles.length === 0) {
            nextRoles = ['CUSTOMER'];
            try {
                await authRepository.assignRole(user.id, 'CUSTOMER');
            } catch (_) {}
        }

        return {
            roles: nextRoles,
            staffEventIds,
        };
    }

    serializeAuthUser(user, roles) {
        return {
            id: user.id,
            email: user.email,
            full_name: user.full_name,
            avatar_url: user.avatar_url,
            roles,
        };
    }

    // --- HELPERS ---
    async hashPassword(password) {
        const salt = await bcrypt.genSalt(parseInt(process.env.BCRYPT_SALT_ROUNDS || '12'));
        return bcrypt.hash(password, salt);
    }

    hashToken(token) {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    async generateAccessToken(user, roles) {
        const effective = await this.resolveEffectiveRoles(user, roles);
        const payload = { sub: user.id, roles: effective.roles };

        if (effective.roles.includes('STAFF')) {
            payload.staff_event_ids = effective.staffEventIds;
        }

        return jwt.sign(
            payload,
            process.env.JWT_ACCESS_SECRET,
            { expiresIn: process.env.JWT_ACCESS_EXPIRES_IN }
        );
    }

    generateRefreshToken() {
        return crypto.randomBytes(40).toString('hex');
    }

    async createAuthSession(user, roles, deviceInfo) {
        const effective = await this.resolveEffectiveRoles(user, roles);
        const accessToken = await this.generateAccessToken(user, effective.roles);
        const refreshToken = this.generateRefreshToken();
        const refreshTokenHash = this.hashToken(refreshToken);

        const expiresAt = new Date(Date.now() + (7 * 24 * 60 * 60 * 1000));
        const deviceName = getDeviceName(deviceInfo);
        await authRepository.createSession({
            user_id: user.id,
            refresh_token_hash: refreshTokenHash,
            user_agent: deviceInfo.userAgent,
            ip_address: deviceInfo.ip,
            device_name: deviceName,
            expires_at: expiresAt,
        });

        await authRepository.updateUserIfColumnsExist(user.id, {
            last_login_at: new Date(),
            last_login_ip: deviceInfo.ip || null,
            last_login_user_agent: deviceInfo.userAgent || null,
            last_login_device: deviceName,
        });

        return { user: this.serializeAuthUser(user, effective.roles), accessToken, refreshToken };
    }

    async sendOtpEmail({ email, otp, subject = 'Ma OTP EventHub' }) {
        await sendEmail({
            email,
            subject,
            message: `Ma OTP cua ban la: ${otp}. Ma co hieu luc trong ${Math.floor(OTP_EXPIRES_SECONDS / 60)} phut.`,
            html: `
                <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
                    <p>Ma OTP cua ban la:</p>
                    <p style="font-size:28px;font-weight:700;letter-spacing:6px">${otp}</p>
                    <p>Ma co hieu luc trong ${Math.floor(OTP_EXPIRES_SECONDS / 60)} phut. Vui long khong chia se ma nay.</p>
                </div>
            `,
        });
    }

    async createOtpChallenge(type, data) {
        const challengeId = crypto.randomBytes(24).toString('hex');
        const otp = generateOtp();
        const expiresAt = new Date(Date.now() + (OTP_EXPIRES_SECONDS * 1000));

        await authRepository.saveOtpChallenge(type, challengeId, {
            ...data,
            otpHash: this.hashToken(otp),
            attempts: 0,
            expiresAt: expiresAt.toISOString(),
        }, expiresAt);

        try {
            await this.sendOtpEmail({
                email: data.email,
                otp,
                subject: data.subject || 'Ma OTP xac thuc EventHub',
            });
        } catch (error) {
            // A challenge without a delivered OTP can never be completed. Remove it
            // so a transient SMTP failure does not leave stale security state.
            await authRepository.deleteOtpChallenge(type, challengeId);
            throw error;
        }

        return {
            challengeId,
            expiresAt: expiresAt.toISOString(),
            email: maskEmail(data.email),
        };
    }

    async consumeOtpChallenge(type, challengeId, otp) {
        const { client: redisClient } = require('../../infrastructure/redis/redis.client');
        const key = `auth_otp:${type}:${challengeId}`;
        const otpHash = this.hashToken(String(otp));

        const lua = `
          local raw = redis.call('GET', KEYS[1])
          if not raw then return { 'NOT_FOUND' } end
          local data = cjson.decode(raw)
          local attempts = tonumber(data.attempts or 0)
          if attempts >= 5 then
            redis.call('DEL', KEYS[1])
            return { 'MAX_ATTEMPTS' }
          end
          if data.otpHash ~= ARGV[1] then
            data.attempts = attempts + 1
            if data.attempts >= 5 then
              redis.call('DEL', KEYS[1])
              return { 'MAX_ATTEMPTS' }
            end
            local ttl = redis.call('TTL', KEYS[1])
            if ttl < 1 then ttl = 60 end
            redis.call('SET', KEYS[1], cjson.encode(data), 'EX', ttl)
            return { 'WRONG_OTP' }
          end
          redis.call('DEL', KEYS[1])
          return { 'OK', raw }
        `;

        let res;
        try {
            res = await redisClient.eval(lua, { keys: [key], arguments: [otpHash] });
        } catch {
            res = null;
        }
        if (!Array.isArray(res)) {
            const challenge = await authRepository.getOtpChallenge(type, challengeId);
            if (!challenge) res = ['NOT_FOUND'];
            else if (new Date(challenge.expiresAt).getTime() < Date.now()) {
                await authRepository.deleteOtpChallenge(type, challengeId);
                res = ['EXPIRED'];
            } else if (Number(challenge.attempts || 0) >= 5) {
                await authRepository.deleteOtpChallenge(type, challengeId);
                res = ['MAX_ATTEMPTS'];
            } else if (otpHash !== challenge.otpHash) {
                await authRepository.saveOtpChallenge(type, challengeId, {
                    ...challenge,
                    attempts: Number(challenge.attempts || 0) + 1,
                }, new Date(challenge.expiresAt));
                res = ['WRONG_OTP'];
            } else {
                await authRepository.deleteOtpChallenge(type, challengeId);
                res = ['OK', JSON.stringify(challenge)];
            }
        }

        const status = Array.isArray(res) ? res[0] : null;
        if (status === 'NOT_FOUND' || status === 'EXPIRED') {
            throw new AppError('Ma OTP khong hop le hoac da het han', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }
        if (status === 'MAX_ATTEMPTS') {
            throw new AppError('Ban da nhap sai OTP qua so lan cho phep', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }
        if (status === 'WRONG_OTP') {
            throw new AppError('Ma OTP khong chinh xac', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }
        const challenge = JSON.parse(res[1]);
        if (challenge.expiresAt && new Date(challenge.expiresAt).getTime() < Date.now()) {
            throw new AppError('Ma OTP da het han', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }
        return challenge;
    }

    // --- CORE LOGIC ---
    async claimWaitingStaffInvitations(user) {
        if (!user?.id || !user?.email) return [];
        try {
            const operationsRepository = require('../operations/operations.repository');
            if (typeof operationsRepository.claimPendingInvitationsForUser === 'function') {
                return await operationsRepository.claimPendingInvitationsForUser(user.id, user.email);
            }
        } catch (err) {
            logger.warn(`Failed to claim pending staff invitations for ${user.email}:`, err);
        }
        return [];
    }

    async register(userData, options = {}) {
        const existingUser = await authRepository.findUserByEmail(userData.email);
        if (existingUser) {
            throw new AppError('Email này đã được sử dụng', 400, ErrorCodes.AUTH_EMAIL_ALREADY_EXISTS);
        }

        const password_hash = await this.hashPassword(userData.password);

        // Create verification token
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = this.hashToken(rawToken);
        const expiresAt = new Date(Date.now() + (parseInt(process.env.EMAIL_VERIFY_EXPIRES_IN) * 1000));

        // Strip plaintext password before saving pending user configuration to Redis
        const { password: _rawPassword, ...safePendingUser } = userData;
        await authRepository.savePendingUser(tokenHash, {
            ...safePendingUser,
            password_hash
        }, expiresAt);

        // Send email
        const clientBaseUrl = resolveEmailClientBaseUrl(options.clientOrigin || null);
        const verifyUrl = `${clientBaseUrl}/verify-email?token=${rawToken}`;
        const mobileAppUrl = `eventhub://verify-email?token=${rawToken}`;
        await sendEmail({
            email: userData.email,
            subject: 'Xác thực tài khoản EventHub',
            message: `Chào mừng bạn đến với EventHub!\n\n` +
                `1. Kích hoạt trực tiếp trên ứng dụng EventHub Mobile: ${mobileAppUrl}\n` +
                `2. Hoặc kích hoạt qua trình duyệt Web: ${verifyUrl}\n\n` +
                `Mã xác thực của bạn (dùng để dán trực tiếp trong ứng dụng): ${rawToken}\n\n` +
                `Mã có hiệu lực trong vòng 24 giờ.`,
        });

        // Return email only because user is not inserted to DB yet (no user.id).
        return { email: userData.email };
    }

    async login(email, password, deviceInfo) {
        const user = await authRepository.findUserByEmail(email);
        if (!user) {
            throw new AppError('Email hoặc mật khẩu không chính xác', 401, ErrorCodes.AUTH_INVALID_CREDENTIALS);
        }

        if (user.status === 'LOCKED') {
            // Check for auto-unblock
            if (user.locked_until && new Date(user.locked_until) < new Date()) {
                await authRepository.updateUser(user.id, {
                    status: 'ACTIVE',
                    lock_reason: null,
                    locked_at: null,
                    locked_until: null,
                    locked_by: null
                });
            } else {
                throw new AppError('Tài khoản của bạn đã bị khóa', 403, ErrorCodes.ACCOUNT_LOCKED, {
                    lockReason: user.lock_reason,
                    lockedAt: user.locked_at ? new Date(user.locked_at).toISOString() : null,
                    lockedUntil: user.locked_until ? new Date(user.locked_until).toISOString() : null,
                    isPermanentLock: user.locked_until === null
                });
            }
        }

        if (!user.email_verified) {
            throw new AppError('Tài khoản email chưa được xác thực', 403, ErrorCodes.AUTH_EMAIL_NOT_VERIFIED);
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            // Brute force protection should be handled in controller/middleware with Redis
            throw new AppError('Email hoặc mật khẩu không chính xác', 401, ErrorCodes.AUTH_INVALID_CREDENTIALS);
        }

        const roles = await authRepository.findUserRoles(user.id);
        const effective = await this.resolveEffectiveRoles(user, roles);
        const hasTwoFactorColumn = await authRepository.userColumnExists('two_factor_enabled');

        if (hasTwoFactorColumn && user.two_factor_enabled) {
            const challenge = await this.createOtpChallenge(ADMIN_LOGIN_OTP_KEY, {
                userId: user.id,
                email: user.email,
                roles: effective.roles,
                deviceInfo,
                subject: 'Ma OTP dang nhap EventHub',
            });

            return {
                requiresTwoFactor: true,
                ...challenge,
            };
        }

        return this.createAuthSession(user, effective.roles, deviceInfo);
    }

    async verifyLoginOtp(challengeId, otp, deviceInfo) {
        const challenge = await this.consumeOtpChallenge(ADMIN_LOGIN_OTP_KEY, challengeId, otp);
        const user = await authRepository.findUserById(challenge.userId);
        if (!user) {
            throw new AppError('Khong tim thay tai khoan', 401, ErrorCodes.AUTH_USER_NOT_FOUND);
        }

        if (user.status === 'LOCKED') {
            throw new AppError('Tai khoan cua ban da bi khoa', 403, ErrorCodes.ACCOUNT_LOCKED);
        }

        const roles = await authRepository.findUserRoles(user.id);
        return this.createAuthSession(user, roles, deviceInfo || challenge.deviceInfo || {});
    }

    async verifyAdminLoginOtp(challengeId, otp, deviceInfo) {
        return this.verifyLoginOtp(challengeId, otp, deviceInfo);
    }

    async googleLogin(credential, deviceInfo) {
        try {
            const ticket = await googleClient.verifyIdToken({
                idToken: credential,
                audience: process.env.GOOGLE_CLIENT_ID,
            });
            const payload = ticket.getPayload();

            if (!payload || !payload.email) {
                throw new AppError('Xác thực tài khoản Google không hợp lệ', 401, ErrorCodes.AUTH_INVALID_TOKEN);
            }

            if (payload.email_verified !== true) {
                throw new AppError('Tài khoản Google chưa được xác thực email.', 403, ErrorCodes.AUTH_EMAIL_NOT_VERIFIED);
            }

            const { email, name, sub: google_id, email_verified, picture } = payload;

            if (email_verified === false) {
                throw new AppError('Tài khoản email Google chưa được xác thực', 403, ErrorCodes.AUTH_EMAIL_NOT_VERIFIED);
            }

            let user = await authRepository.findUserByEmail(email);

            if (!user) {
                // Register if not found
                user = await authRepository.createUser({
                    email,
                    full_name: name,
                    password_hash: '*', // No password needed for OAuth
                    phone: null,
                    google_id,
                    email_verified: email_verified || false,
                    avatar_url: picture || null,
                });
                await authRepository.assignRole(user.id, 'CUSTOMER');
                if (email_verified) {
                    await this.claimWaitingStaffInvitations(user);
                }
            } else {
                if (user.status === 'LOCKED') {
                    if (user.locked_until && new Date(user.locked_until) < new Date()) {
                        await authRepository.updateUser(user.id, {
                            status: 'ACTIVE',
                            lock_reason: null,
                            locked_at: null,
                            locked_until: null,
                            locked_by: null
                        });
                    } else {
                        throw new AppError('Tài khoản của bạn đã bị khóa', 403, ErrorCodes.ACCOUNT_LOCKED, {
                            lockReason: user.lock_reason,
                            lockedAt: user.locked_at ? new Date(user.locked_at).toISOString() : null,
                            lockedUntil: user.locked_until ? new Date(user.locked_until).toISOString() : null,
                            isPermanentLock: user.locked_until === null
                        });
                    }
                }
                // Update google_id if it's the first time linking
                if (!user.google_id) {
                    user = await authRepository.updateUser(user.id, { google_id });
                }

                if (!user.avatar_url && picture) {
                    user = await authRepository.updateUser(user.id, { avatar_url: picture });
                }
            }

            // Now proceed with normal login flow (enforce 2FA if enabled)
            const roles = await authRepository.findUserRoles(user.id);
            const effective = await this.resolveEffectiveRoles(user, roles);
            const hasTwoFactorColumn = await authRepository.userColumnExists('two_factor_enabled');

            if (hasTwoFactorColumn && user.two_factor_enabled) {
                const challenge = await this.createOtpChallenge(ADMIN_LOGIN_OTP_KEY, {
                    userId: user.id,
                    email: user.email,
                    roles: effective.roles,
                    deviceInfo,
                    subject: 'Ma OTP dang nhap EventHub',
                });

                return {
                    requiresTwoFactor: true,
                    ...challenge,
                };
            }

            return this.createAuthSession(user, effective.roles, deviceInfo);

        } catch (error) {
            // Re-throw AppErrors (e.g., ACCOUNT_LOCKED) trực tiếp,
            // không bọc lại thành lỗi generic.
            if (error instanceof AppError) {
                throw error;
            }
            logger.error('Google OAuth error', error);
            throw new AppError('Đăng nhập Google thất bại', 401, ErrorCodes.AUTH_INVALID_CREDENTIALS);
        }
    }

    async refresh(token, deviceInfo) {
        const hash = this.hashToken(token);
        const session = await authRepository.findSessionByHash(hash);

        if (!session) {
            throw new AppError('Phiên đăng nhập không hợp lệ hoặc đã hết hạn', 401, ErrorCodes.AUTH_INVALID_TOKEN);
        }

        const user = await authRepository.findUserById(session.user_id);
        if (!user) {
            throw new AppError('Không tìm thấy thông tin tài khoản', 401, ErrorCodes.AUTH_USER_NOT_FOUND);
        }

        if (user.status === 'LOCKED') {
            if (user.locked_until && new Date(user.locked_until) < new Date()) {
                await authRepository.updateUser(user.id, {
                    status: 'ACTIVE',
                    lock_reason: null,
                    locked_at: null,
                    locked_until: null,
                    locked_by: null
                });
            } else {
                throw new AppError('Tài khoản của bạn đã bị khóa', 403, ErrorCodes.ACCOUNT_LOCKED, {
                    lockReason: user.lock_reason,
                    lockedAt: user.locked_at ? new Date(user.locked_at).toISOString() : null,
                    lockedUntil: user.locked_until ? new Date(user.locked_until).toISOString() : null,
                    isPermanentLock: user.locked_until === null
                });
            }
        }

        const roles = await authRepository.findUserRoles(user.id);
        const effective = await this.resolveEffectiveRoles(user, roles);

        // Rotate token — revoke old session by its hash
        await authRepository.revokeSessionByHash(hash);

        const newAccessToken = await this.generateAccessToken(user, effective.roles);
        const newRefreshToken = this.generateRefreshToken();
        const newHash = this.hashToken(newRefreshToken);

        await authRepository.createSession({
            user_id: user.id,
            refresh_token_hash: newHash,
            user_agent: deviceInfo.userAgent,
            ip_address: deviceInfo.ip,
            device_name: getDeviceName(deviceInfo),
            expires_at: session.expires_at,
        });

        return { accessToken: newAccessToken, refreshToken: newRefreshToken };
    }

    async logout(token) {
        const hash = this.hashToken(token);
        const session = await authRepository.findSessionByHash(hash);
        if (session) {
            await authRepository.revokeSessionByHash(hash);
        }
    }

    async forgotPassword(email) {
        const user = await authRepository.findUserByEmail(email);
        if (!user) return; // Anti-enumeration: always return success

        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = this.hashToken(rawToken);
        const expiresAt = new Date(Date.now() + (parseInt(process.env.PASSWORD_RESET_EXPIRES_IN || '3600') * 1000));

        await authRepository.createPasswordResetToken(user.id, tokenHash, expiresAt);

        const resetUrl = `${process.env.CLIENT_URL}/reset-password?token=${rawToken}`;
        const mobileResetUrl = `eventhub://reset-password?token=${rawToken}`;
        await sendEmail({
            email: user.email,
            subject: 'Yêu cầu đặt lại mật khẩu EventHub',
            message: `Xin chào!\n\n` +
                `Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản EventHub của bạn.\n\n` +
                `1. Đặt lại trực tiếp trên ứng dụng EventHub Mobile: ${mobileResetUrl}\n` +
                `2. Hoặc đặt lại qua trình duyệt Web: ${resetUrl}\n\n` +
                `Mã đặt lại mật khẩu của bạn (dùng để dán trực tiếp trong ứng dụng): ${rawToken}\n\n` +
                `Mã có hiệu lực trong vòng 1 giờ. Nếu bạn không gửi yêu cầu này, vui lòng bỏ qua email.`,
        });
    }

    async resetPassword(token, newPassword) {
        const hash = this.hashToken(token);
        const resetRecord = await authRepository.findPasswordResetToken(hash);

        if (!resetRecord) {
            throw new AppError('Yêu cầu đặt lại mật khẩu không hợp lệ hoặc đã hết hạn', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }

        const password_hash = await this.hashPassword(newPassword);
        await authRepository.updateUserIfColumnsExist(resetRecord.user_id, {
            password_hash,
            password_changed_at: new Date(),
        });
        await authRepository.usePasswordResetToken(resetRecord.id); // deletes key

        // Revoke all sessions after password reset
        await authRepository.revokeAllUserSessions(resetRecord.user_id);
    }

    async verifyEmail(token) {
        const hash = this.hashToken(token);

        // Fetch from Redis
        const pendingUser = await authRepository.getPendingUser(hash);
        if (!pendingUser) {
            throw new AppError('Yêu cầu xác thực tài khoản không hợp lệ hoặc đã hết hạn', 400, ErrorCodes.AUTH_INVALID_TOKEN);
        }

        // Insert user into PostgreSQL
        const user = await authRepository.createUser({
            ...pendingUser,
            email_verified: true,
        });
        await authRepository.updateUserIfColumnsExist(user.id, {
            password_changed_at: new Date(),
        });

        // Assign the default role
        await authRepository.assignRole(user.id, 'CUSTOMER');

        // Link any waiting staff invitations for this verified email (without auto-assigning STAFF role)
        await this.claimWaitingStaffInvitations(user);

        // Clean up Redis
        await authRepository.deletePendingUser(hash);
    }
}

module.exports = new AuthService();
