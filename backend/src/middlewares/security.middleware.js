const helmet = require('helmet');
const cors = require('cors');
const hpp = require('hpp');

function parseOriginUrl(origin) {
    try {
        return new URL(origin);
    } catch {
        return null;
    }
}

function getConfiguredOrigins() {
    const origins = new Set();
    const candidates = [
        process.env.CLIENT_URL,
        process.env.APP_URL,
        ...(process.env.CORS_ALLOWED_ORIGINS ? process.env.CORS_ALLOWED_ORIGINS.split(',') : []),
    ];
    for (const raw of candidates) {
        if (!raw || typeof raw !== 'string') continue;
        const parsed = parseOriginUrl(raw.trim());
        if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
            origins.add(parsed.origin);
        }
    }
    return origins;
}

function isAllowedCorsOrigin(origin) {
    const parsed = parseOriginUrl(origin);
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        return false;
    }

    if (getConfiguredOrigins().has(parsed.origin)) {
        return true;
    }

    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
        return true;
    }

    if (parsed.protocol === 'https:') {
        if (host === 'eventhub.id.vn' || host.endsWith('.eventhub.id.vn')) {
            return true;
        }
        if (/^(?:eventhub|event-hub)(?:-[a-z0-9-]+)*\.vercel\.app$/i.test(host)) {
            return true;
        }
    }

    return false;
}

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
            // Cho phép requests không có Origin (mobile app, curl, server-to-server)
            if (!origin) return callback(null, true);

            if (isAllowedCorsOrigin(origin)) {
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
            'x-idempotency-key',
            'X-Turnstile-Token',
            'x-turnstile-token',
            'CF-Turnstile-Response',
            'cf-turnstile-response',
            'X-Booking-Token',
            'x-booking-token',
            'X-Queue-Session-Id',
            'x-queue-session-id',
            'X-Queue-Token',
            'x-queue-token'
        ]
    }));

    app.use(hpp());
};

module.exports = securityMiddlewares;
