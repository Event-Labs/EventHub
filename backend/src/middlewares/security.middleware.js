const helmet = require('helmet');
const cors = require('cors');
const hpp = require('hpp');

const securityMiddlewares = (app) => {
    // Tắt CORP của helmet để không chặn resources cross-origin; chặn tuyệt đối clickjacking
    app.use(helmet({
        crossOriginResourcePolicy: false,
        frameguard: { action: 'deny' },
        contentSecurityPolicy: {
            directives: {
                ...helmet.contentSecurityPolicy.getDefaultDirectives(),
                'frame-ancestors': ["'none'"],
            },
        },
    }));

    app.use(cors({
        origin: function (origin, callback) {
            // Cho phép requests không có origin (curl, mobile app, server-to-server)
            if (!origin) return callback(null, true);

            const normalizedOrigin = String(origin).trim().replace(/\/$/, '');
            const clientUrl = String(process.env.CLIENT_URL || '').trim().replace(/\/$/, '');
            const appUrl = String(process.env.APP_URL || '').trim().replace(/\/$/, '');
            const extraOrigins = String(process.env.CORS_ALLOWED_ORIGINS || '')
                .split(',')
                .map((o) => o.trim().replace(/\/$/, ''))
                .filter(Boolean);

            const isOfficialDomain =
                normalizedOrigin === 'https://eventhub.id.vn' ||
                /^https:\/\/([a-zA-Z0-9-]+\.)+eventhub\.id\.vn$/.test(normalizedOrigin);

            const isLocalhost =
                process.env.NODE_ENV !== 'production' &&
                /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalizedOrigin);

            if (
                normalizedOrigin === clientUrl ||
                normalizedOrigin === appUrl ||
                extraOrigins.includes(normalizedOrigin) ||
                isOfficialDomain ||
                isLocalhost
            ) {
                return callback(null, true);
            }

            return callback(null, false);
        },
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: [
            'Content-Type',
            'Authorization',
            'X-Organizer-Sensitive-Token',
            'X-Claim-Token',
            'X-Device-Id',
            'X-Device-Secret',
            'X-Mac-Address',
            'CF-Connecting-IP',
            'ngrok-skip-browser-warning',
            'Idempotency-Key',
            'idempotency-key',
            'X-Idempotency-Key',
            'x-idempotency-key'
        ]
    }));

    app.use(hpp());
};

module.exports = securityMiddlewares;
