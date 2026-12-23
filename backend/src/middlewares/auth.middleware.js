const jwt = require('jsonwebtoken');
const AppError = require('../core/errors/AppError');
const ErrorCodes = require('../core/errors/errorCodes');
const authRepository = require('../modules/auth/auth.repository');
const { getAuthUserById } = require('../core/security/authUserCache');

const protect = async (req, res, next) => {
    let token;

    const isStreamRoute =
        req.path?.endsWith('/stream') ||
        req.originalUrl?.includes('/stream') ||
        /(?:\/stream|\/download|\/document-preview)(?:\?|$)/i.test(req.originalUrl || req.path || '');

    if (
        req.headers.authorization &&
        req.headers.authorization.toLowerCase().startsWith('bearer ')
    ) {
        token = req.headers.authorization.split(' ')[1];
    } else if (isStreamRoute && req.query && typeof req.query.token === 'string') {
        token = req.query.token;
    }

    if (!token) {
        return next(new AppError('Not authorized to access this route', 401, ErrorCodes.AUTH_REQUIRED));
    }

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    } catch (err) {
        if (err.name === 'TokenExpiredError') {
            return next(new AppError('Token expired', 401, ErrorCodes.AUTH_EXPIRED_TOKEN));
        }
        return next(new AppError('Invalid token', 401, ErrorCodes.AUTH_INVALID_TOKEN));
    }

    try {
        // --- REAL-TIME STATUS CHECK (cached short-lived in Redis + L1 with immediate invalidation on lock/password change) ---
        const user = await getAuthUserById(decoded.sub);
        
        if (!user) {
            return next(new AppError('User not found', 401, ErrorCodes.AUTH_USER_NOT_FOUND));
        }

        if (user.status === 'LOCKED') {
            const isPermanent = user && user.locked_until === null;
            return next(new AppError('Account is locked', 403, ErrorCodes.ACCOUNT_LOCKED, {
                lockReason: user?.lock_reason || 'Tài khoản bị khóa bởi hệ thống',
                lockedAt: user?.locked_at ? new Date(user.locked_at).toISOString() : null,
                lockedUntil: user?.locked_until ? new Date(user.locked_until).toISOString() : null,
                isPermanentLock: isPermanent
            }));
        }

        const normalizedStatus = String(user.status || 'ACTIVE').toUpperCase();
        if (['INACTIVE', 'BLOCKED', 'SUSPENDED', 'DISABLED'].includes(normalizedStatus)) {
            return next(new AppError('Account is inactive or suspended', 403, ErrorCodes.AUTH_FORBIDDEN));
        }

        // Invalidate access tokens issued before the most recent password change/reset
        if (user.password_changed_at && decoded.iat) {
            const changedMs = new Date(user.password_changed_at).getTime();
            const issuedMs = (Number(decoded.iat) + 1) * 1000;
            if (Number.isFinite(changedMs) && issuedMs < changedMs) {
                return next(new AppError('Session invalidated due to password change', 401, ErrorCodes.AUTH_INVALID_TOKEN));
            }
        }
        
        req.user = decoded; // { sub: userId, roles, jti }
        req.authUser = user;
        if (req.user && !req.user.role && Array.isArray(req.user.roles)) {
            req.user.role = req.user.roles.includes('ADMIN') ? 'ADMIN' : req.user.roles[0];
        }
        next();
    } catch (err) {
        if (err instanceof AppError) return next(err);
        return next(err);
    }
};

const normalizeRole = (role) => String(role).toUpperCase();

const authorize = (...roles) => {
    const requiredRoles = roles.map(normalizeRole);

    return (req, res, next) => {
        if (!req.user || !req.user.roles) {
            return next(new AppError('Roles not found in token', 403, ErrorCodes.AUTH_FORBIDDEN));
        }

        const userRoles = req.user.roles.map(normalizeRole);
        const hasRole = requiredRoles.some((role) => userRoles.includes(role));
        if (!hasRole) {
            return next(new AppError('You do not have permission to perform this action', 403, ErrorCodes.AUTH_FORBIDDEN));
        }
        next();
    };
};

module.exports = { protect, authorize };
