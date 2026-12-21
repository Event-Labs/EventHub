const { z } = require('zod');
const dotenv = require('dotenv');

dotenv.config();

const cleanEnvValue = (value) => {
    const text = String(value ?? '').trim();
    if (
        text.length >= 2
        && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
    ) {
        return text.slice(1, -1).trim();
    }
    return text;
};

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.string().transform(Number).default('3000'),
    APP_URL: z.string().url(),
    CLIENT_URL: z.string().url(),

    DATABASE_URL: z.string().url(),

    REDIS_URL: z.string().url().optional(),
    REDIS_PASSWORD: z.string().optional(),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_EXPIRES_IN: z.string().default('2h'),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

    SMTP_HOST: z.string().transform(cleanEnvValue),
    SMTP_PORT: z.string().transform(cleanEnvValue).transform(Number),
    SMTP_USER: z.string().transform(cleanEnvValue),
    SMTP_PASS: z.string().transform(cleanEnvValue),
    EMAIL_FROM: z.preprocess(cleanEnvValue, z.string().email()),

    GOOGLE_CLIENT_ID: z.string().optional(),
    FINANCIAL_AI_URL: z.string().url().optional(),
    FINANCIAL_AI_PROVIDER: z.enum(['auto', 'fastapi', 'gradio']).default('auto'),
    FINANCIAL_AI_MODEL: z.string().optional(),
    FINANCIAL_AI_TIMEOUT_MS: z.string().optional(),

    PLATFORM_PAYOS_CLIENT_ID: z.string().optional(),
    PLATFORM_PAYOS_API_KEY: z.string().optional(),
    PLATFORM_PAYOS_CHECKSUM_KEY: z.string().optional(),
    PAYOS_BASE_URL: z.string().url().optional(),
    PAYOS_EXPECTED_EGRESS_IP: z.string().optional(),
    PAYOS_STATIC_PROXY_URL: z.string().optional(),
    PAYOS_EGRESS_MODE: z.enum(['auto', 'proxy', 'direct_nat']).default('auto'),

    CRED_MASTER_KEY_CURRENT: z.coerce.number().int().positive().default(1),
    CRED_MASTER_KEY_V1: z.string().optional().refine((val) => {
        if (!val) return true;
        const clean = String(val).trim();
        if (!/^[A-Za-z0-9+/=]+$/.test(clean)) return false;
        return Buffer.from(clean, 'base64').length === 32;
    }, { message: 'CRED_MASTER_KEY_V1 must be valid Base64 decoding to exactly 32 bytes' }),

    CLOUDFLARE_TURNSTILE_SITE_KEY: z.string().optional(),
    CLOUDFLARE_TURNSTILE_SECRET_KEY: z.string().optional(),
    TURNSTILE_ALLOWED_HOSTNAMES: z.string().optional(),

    BCRYPT_SALT_ROUNDS: z.string().transform(Number).default('10'),
    EMAIL_VERIFY_EXPIRES_IN: z.string().transform(Number).default('86400'),
    PASSWORD_RESET_EXPIRES_IN: z.string().transform(Number).default('3600'),

    IOT_PAIRING_TTL_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
    IOT_PENDING_SECRET_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
    IOT_HEARTBEAT_ONLINE_THRESHOLD_SEC: z.coerce.number().int().min(15).max(3600).default(90),
    IOT_POLL_INTERVAL_SEC: z.coerce.number().int().min(1).max(60).default(4),

    INTERNAL_METRICS_KEY: z.preprocess((val) => (val === undefined ? '' : cleanEnvValue(val)), z.string()),
    SERVER_NODES: z.preprocess((val) => (val === undefined ? '' : cleanEnvValue(val)), z.string()),
    AI_SERVER_NODES: z.preprocess((val) => (val === undefined ? '' : cleanEnvValue(val)), z.string()),
});

const TEST_ENV_DEFAULTS = {
    APP_URL: 'http://localhost:3000',
    CLIENT_URL: 'http://localhost:5173',
    DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/eventhub_test',
    JWT_ACCESS_SECRET: 'test-jwt-access-secret-key-minimum-32-chars',
    JWT_REFRESH_SECRET: 'test-jwt-refresh-secret-key-minimum-32-chars',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SMTP_USER: 'test-user',
    SMTP_PASS: 'test-pass',
    EMAIL_FROM: 'noreply@example.com',
};

const envInput = process.env.NODE_ENV === 'test'
    ? { ...TEST_ENV_DEFAULTS, ...process.env }
    : process.env;

const result = envSchema.safeParse(envInput);

if (!result.success) {
    console.error('❌ Invalid environment variables:', result.error.format());
    if (process.env.NODE_ENV === 'test') {
        throw new Error('Invalid environment variables in test mode');
    }
    process.exit(1);
}

module.exports = result.data;
