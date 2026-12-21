const winston = require('winston');

const levels = {
    error: 0,
    warn: 1,
    info: 2,
    http: 3,
    debug: 4,
};

const level = () => {
    const env = process.env.NODE_ENV || 'development';
    const isDevelopment = env === 'development';
    return process.env.LOG_LEVEL || (isDevelopment ? 'debug' : 'info');
};

const colors = {
    error: 'red',
    warn: 'yellow',
    info: 'green',
    http: 'magenta',
    debug: 'white',
};

winston.addColors(colors);

const REDACT_KEYS = new Set([
    'x-api-key',
    'x-client-id',
    'x-signature',
    'x-organizer-sensitive-token',
    'x-device-secret',
    'apikey',
    'api_key',
    'checksumkey',
    'checksum_key',
    'payoutapikey',
    'payout_api_key',
    'payoutchecksumkey',
    'payout_checksum_key',
    'api_key_encrypted',
    'checksum_key_encrypted',
    'payout_api_key_encrypted',
    'payout_checksum_key_encrypted',
    'bank_account_number',
    'bankaccountnumber',
    'payer_account_number',
    'payer_account_name',
    'counteraccountnumber',
    'counter_account_number',
    'counteraccountname',
    'counter_account_name',
    'toaccountnumber',
    'to_account_number',
    'accountnumber',
    'account_number',
    'individual_identity_number',
    'kyc_ocr_data',
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'password',
    'password_hash',
    'token',
    'rawtoken',
    'accesstoken',
    'access_token',
    'refreshtoken',
    'refresh_token',
    'sensitivetoken',
    'sensitive_token',
    'otp',
    'secret',
    'client_secret',
    'master_key',
    'masterkey',
]);

const SENSITIVE_TEXT_REGEX = /(["']?(?:x-api-key|apiKey|api_key|checksumKey|checksum_key|payoutApiKey|payoutChecksumKey|payout_api_key|payout_checksum_key|bank_account_number|bankAccountNumber|payer_account_number|counterAccountNumber|counterAccountName|toAccountNumber|authorization|cookie|set-cookie|api_key_encrypted|checksum_key_encrypted|password|password_hash|access_token|refresh_token|accessToken|refreshToken|x-organizer-sensitive-token|sensitiveToken|sensitive_token|client_secret|otp|secret)["']?\s*[:=]\s*)(?:(Bearer\s+[^\s"',;]+)|(["'][^"']*["']|[^\s"',;}]+))/gi;

function redactString(str) {
    if (typeof str !== 'string' || !str) return str;
    return str.replace(SENSITIVE_TEXT_REGEX, '$1"[REDACTED]"');
}

function redactValue(obj, seen = new WeakSet()) {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj === 'string') return redactString(obj);
    if (typeof obj !== 'object') return obj;
    if (seen.has(obj)) return '[Circular]';
    seen.add(obj);

    if (Array.isArray(obj)) {
        return obj.map((item) => redactValue(item, seen));
    }

    if (obj instanceof Error) {
        const safeErr = {
            name: obj.name,
            message: redactString(obj.message),
            code: obj.code,
            statusCode: obj.statusCode,
        };
        if (obj.config && typeof obj.config === 'object') {
            safeErr.config = {
                method: obj.config.method,
                url: obj.config.url,
                headers: redactValue(obj.config.headers, seen),
                data: redactValue(obj.config.data, seen),
            };
        }
        if (obj.response && typeof obj.response === 'object') {
            safeErr.response = {
                status: obj.response.status,
                data: redactValue(obj.response.data, seen),
            };
        }
        return safeErr;
    }

    const copy = {};
    for (const [k, v] of Object.entries(obj)) {
        if (REDACT_KEYS.has(k.toLowerCase())) {
            copy[k] = '[REDACTED]';
        } else if (typeof v === 'object' && v !== null) {
            copy[k] = redactValue(v, seen);
        } else if (typeof v === 'string') {
            copy[k] = redactString(v);
        } else {
            copy[k] = v;
        }
    }
    return copy;
}

const redactFormat = winston.format((info) => {
    const seen = new WeakSet();
    for (const key of Object.keys(info)) {
        if (REDACT_KEYS.has(key.toLowerCase())) {
            info[key] = '[REDACTED]';
        } else if (typeof info[key] === 'object' && info[key] !== null) {
            info[key] = redactValue(info[key], seen);
        }
    }
    if (typeof info.message === 'string') {
        info.message = redactString(info.message);
    }
    return info;
});

const format = winston.format.combine(
    winston.format.errors({ stack: true }),
    redactFormat(),
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss:ms' }),
    winston.format.colorize({ all: true }),
    winston.format.printf(
        (info) => `${info.timestamp} ${info.level}: ${info.message}`
    )
);

const transports = [
    new winston.transports.Console(),
    new winston.transports.File({
        filename: 'logs/error.log',
        level: 'error',
    }),
    new winston.transports.File({ filename: 'logs/all.log' }),
];

const logger = winston.createLogger({
    level: level(),
    levels,
    format,
    transports,
});

logger.redactValue = redactValue;
logger.redactString = redactString;

module.exports = logger;
