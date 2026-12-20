const authService = require('./auth.service');
const ApiResponse = require('../../core/response/ApiResponse');
const {
    registerSchema,
    loginSchema,
    forgotPasswordSchema,
    resetPasswordSchema,
    verifyEmailSchema,
    googleLoginSchema,
    adminOtpSchema
} = require('./auth.validation');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const { getClientIp: resolveTrustedClientIp } = require('../../core/security/ipResolver');

function getClientIp(req) {
    return normalizeIp(resolveTrustedClientIp(req));
}

function normalizeIp(ip) {
    const value = String(ip || '').trim();
    if (!value) return null;
    if (['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(value)) {
        return 'Localhost (::1)';
    }
    if (value.startsWith('::ffff:')) {
        return value.slice('::ffff:'.length);
    }
    return value;
}

function getDeviceInfo(req) {
    return {
        userAgent: req.headers['user-agent'],
        browserHints: req.headers['sec-ch-ua'],
        platform: req.headers['sec-ch-ua-platform'],
        ip: getClientIp(req),
    };
}

class AuthController {
    cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: process.env.NODE_ENV === 'production' ? 'None' : 'Lax',
        path: '/',
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    };

    getCaptchaConfig = async (req, res) => {
        const captchaService = require('../../core/security/captcha.service');
        res.status(200).json(ApiResponse.success(captchaService.getPublicConfig(), 'OK'));
    };

    register = async (req, res, next) => {
        try {
            if (process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY) {
                const captchaService = require('../../core/security/captcha.service');
                const captchaToken =
                    req.body?.captcha_token ||
                    req.body?.captchaToken ||
                    req.body?.['cf-turnstile-response'] ||
                    req.headers['x-turnstile-token'] ||
                    null;
                const verification = await captchaService.verifyTurnstileToken(captchaToken, getClientIp(req), {
                    expectedAction: 'register',
                });
                if (!verification.success) {
                    const isOutage = verification.reason === 'VERIFICATION_SERVICE_UNAVAILABLE';
                    throw new AppError(
                        isOutage
                            ? 'Dịch vụ xác thực CAPTCHA tạm thời gián đoạn. Vui lòng thử lại sau.'
                            : 'Vui lòng xác thực CAPTCHA để đăng ký tài khoản.',
                        isOutage ? 503 : 403,
                        ErrorCodes.CAPTCHA_REQUIRED,
                        {
                            requireCaptcha: !isOutage,
                            reason: verification.reason,
                            turnstileSiteKey: captchaService.getPublicConfig().siteKey,
                        }
                    );
                }
            }
            const validatedData = registerSchema.parse(req.body);
            const clientOrigin = req.headers.origin || req.headers.referer || null;
            const user = await authService.register(validatedData, { clientOrigin });
            res.status(201).json(ApiResponse.success(user, 'User registered. Please check email for verification.'));
        } catch (err) {
            next(err);
        }
    };

    login = async (req, res, next) => {
        try {
            const validatedData = loginSchema.parse(req.body);
            const deviceInfo = getDeviceInfo(req);

            const result = await authService.login(
                validatedData.email,
                validatedData.password,
                deviceInfo
            );

            if (result.requiresTwoFactor) {
                res.status(200).json(ApiResponse.success({
                    requiresTwoFactor: true,
                    challengeId: result.challengeId,
                    expiresAt: result.expiresAt,
                    email: result.email,
                }, 'Admin OTP required'));
                return;
            }

            const { user, accessToken, refreshToken } = result;

            const cookieOptions = { ...this.cookieOptions };
            if (validatedData.remember === false) {
                delete cookieOptions.maxAge;
            }

            res.cookie('refresh_token', refreshToken, cookieOptions);
            res.status(200).json(ApiResponse.success({ user, accessToken }, 'Login successful'));
        } catch (err) {
            next(err);
        }
    };

    verifyLoginOtp = async (req, res, next) => {
        try {
            const { challengeId, otp, remember } = adminOtpSchema.parse(req.body);
            const deviceInfo = getDeviceInfo(req);
            const { user, accessToken, refreshToken } = await authService.verifyLoginOtp(challengeId, otp, deviceInfo);

            const cookieOptions = { ...this.cookieOptions };
            if (remember === false) {
                delete cookieOptions.maxAge;
            }

            res.cookie('refresh_token', refreshToken, cookieOptions);
            res.status(200).json(ApiResponse.success({ user, accessToken }, 'Login OTP verified'));
        } catch (err) {
            next(err);
        }
    };

    verifyAdminOtp = this.verifyLoginOtp;

    googleLogin = async (req, res, next) => {
        try {
            const { credential, remember } = googleLoginSchema.parse(req.body);
            const deviceInfo = getDeviceInfo(req);

            const result = await authService.googleLogin(credential, deviceInfo);

            if (result.requiresTwoFactor) {
                res.status(200).json(ApiResponse.success({
                    requiresTwoFactor: true,
                    challengeId: result.challengeId,
                    expiresAt: result.expiresAt,
                    email: result.email,
                }, 'Login OTP required'));
                return;
            }

            const { user, accessToken, refreshToken } = result;

            const cookieOptions = { ...this.cookieOptions };
            if (remember === false) {
                delete cookieOptions.maxAge;
            }

            res.cookie('refresh_token', refreshToken, cookieOptions);
            res.status(200).json(ApiResponse.success({ user, accessToken }, 'Google Login successful'));
        } catch (err) {
            next(err);
        }
    };

    refresh = async (req, res, next) => {
        try {
            const token = req.cookies.refresh_token;
            if (!token) {
                throw new AppError('Refresh token not found', 401, ErrorCodes.AUTH_INVALID_TOKEN);
            }

            const deviceInfo = getDeviceInfo(req);

            const { accessToken, refreshToken } = await authService.refresh(token, deviceInfo);

            res.cookie('refresh_token', refreshToken, this.cookieOptions);
            res.status(200).json(ApiResponse.success({ accessToken }, 'Token refreshed'));
        } catch (err) {
            next(err);
        }
    };

    logout = async (req, res, next) => {
        try {
            const token = req.cookies.refresh_token;
            if (token) {
                await authService.logout(token);
            }
            const clearOptions = { ...this.cookieOptions };
            delete clearOptions.maxAge;
            res.clearCookie('refresh_token', clearOptions);
            res.status(200).json(ApiResponse.success(null, 'Logged out successfully'));
        } catch (err) {
            next(err);
        }
    };

    forgotPassword = async (req, res, next) => {
        try {
            const { email } = forgotPasswordSchema.parse(req.body);
            await authService.forgotPassword(email);
            res.status(200).json(ApiResponse.success(null, 'Reset link sent if email exists'));
        } catch (err) {
            next(err);
        }
    };

    resetPassword = async (req, res, next) => {
        try {
            const { token, newPassword } = resetPasswordSchema.parse(req.body);
            await authService.resetPassword(token, newPassword);
            res.status(200).json(ApiResponse.success(null, 'Password has been reset'));
        } catch (err) {
            next(err);
        }
    };

    verifyEmail = async (req, res, next) => {
        try {
            const { token } = verifyEmailSchema.parse(req.query); // Usually from query param in link
            await authService.verifyEmail(token);
            res.status(200).json(ApiResponse.success(null, 'Email verified successfully'));
        } catch (err) {
            next(err);
        }
    };
}

module.exports = new AuthController();
